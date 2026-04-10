const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const API_BASE = "https://www.googleapis.com/youtube/v3";
const DEFAULT_OAUTH_CLIENT_ID =
  "862907391817-qbg1n6i3fsdli7177iiej4eq91ctnh0r.apps.googleusercontent.com";
const HOURLY_ALARM = "youtube-hourly-search";

function csvToList(value) {
  return (value || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

function parseISODurationToMinutes(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso || "");
  if (!m) return 0;
  return Number(m[1] || 0) * 60 + Number(m[2] || 0) + Number(m[3] || 0) / 60;
}

function parseCriteria(settings = {}) {
  const windowPreset = settings.windowPreset || "30";
  const customDays = Math.max(1, Number(settings.customDays || 0));
  const daysWindow = windowPreset === "custom" ? customDays : Number(windowPreset || 30);
  const minDuration = settings.minDuration ? Number(settings.minDuration) : null;
  const maxDuration = settings.maxDuration ? Number(settings.maxDuration) : null;
  return {
    includeKeywords: csvToList(settings.includeKeywords),
    excludeKeywords: csvToList(settings.excludeKeywords),
    includeChannels: csvToList(settings.includeChannels),
    excludeChannels: csvToList(settings.excludeChannels),
    daysWindow,
    minDuration,
    maxDuration,
    sortBy: settings.sortBy || "relevance",
  };
}

function includesAny(text, list) {
  if (!list.length) return true;
  return list.some((word) => text.includes(word));
}

function excludesAll(text, list) {
  return list.every((word) => !text.includes(word));
}

function channelAllowed(channel, includeChannels, excludeChannels) {
  const ch = (channel || "").toLowerCase();
  const includeOk = !includeChannels.length || includeChannels.some((x) => ch.includes(x));
  const excludeOk = excludeChannels.every((x) => !ch.includes(x));
  return includeOk && excludeOk;
}

function scoreRelevance(video, criteria) {
  let score = 0;
  const title = video.title.toLowerCase();
  for (const k of criteria.includeKeywords) if (title.includes(k)) score += 8;
  for (const k of criteria.excludeKeywords) if (title.includes(k)) score -= 20;
  const daysAgo = (Date.now() - new Date(video.publishedAt).getTime()) / (1000 * 60 * 60 * 24);
  score += Math.max(0, 14 - Math.min(daysAgo, 14));
  return score;
}

function sortVideos(videos, criteria) {
  if (criteria.sortBy === "newest") {
    videos.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
    return;
  }
  if (criteria.sortBy === "channel") {
    videos.sort((a, b) => {
      const c = a.channelTitle.localeCompare(b.channelTitle);
      if (c !== 0) return c;
      return new Date(b.publishedAt) - new Date(a.publishedAt);
    });
    return;
  }
  videos.sort((a, b) => scoreRelevance(b, criteria) - scoreRelevance(a, criteria));
}

function buildAuthUrl(clientId, redirectUri, state, prompt = "none") {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "token",
    scope: YOUTUBE_SCOPE,
    include_granted_scopes: "true",
    prompt,
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function getOAuthTokenSilent(clientId) {
  const redirectUri = chrome.identity.getRedirectURL();
  const state = crypto.randomUUID();
  const url = buildAuthUrl(clientId, redirectUri, state, "none");
  const finalUrl = await chrome.identity.launchWebAuthFlow({ url, interactive: false });
  if (!finalUrl) throw new Error("Silent OAuth did not complete.");
  const hash = finalUrl.split("#")[1] || "";
  const data = new URLSearchParams(hash);
  if (data.get("state") !== state) throw new Error("OAuth state mismatch.");
  if (data.get("error")) throw new Error(`OAuth error: ${data.get("error")}`);
  const token = data.get("access_token");
  if (!token) throw new Error("Missing access token.");
  const expiresIn = Number(data.get("expires_in") || 3600);
  return { token, expiresAt: Date.now() + expiresIn * 1000 };
}

async function apiGet(path, token, params = {}) {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${API_BASE}${path}?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);
  return res.json();
}

async function fetchSubscriptionChannelIds(token) {
  const ids = [];
  let pageToken = "";
  do {
    const data = await apiGet("/subscriptions", token, {
      part: "snippet",
      mine: "true",
      maxResults: "50",
      pageToken,
    });
    (data.items || []).forEach((item) => {
      const cid = item?.snippet?.resourceId?.channelId;
      if (cid) ids.push(cid);
    });
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return [...new Set(ids)];
}

async function fetchUploadsPlaylists(token, channelIds) {
  const map = new Map();
  for (let i = 0; i < channelIds.length; i += 50) {
    const data = await apiGet("/channels", token, {
      part: "contentDetails",
      id: channelIds.slice(i, i + 50).join(","),
      maxResults: "50",
    });
    (data.items || []).forEach((item) => {
      const uploads = item?.contentDetails?.relatedPlaylists?.uploads;
      if (item.id && uploads) map.set(item.id, uploads);
    });
  }
  return map;
}

async function fetchRecentUploads(token, uploadsPlaylistMap, cutoffIso) {
  const cutoff = new Date(cutoffIso).getTime();
  const results = [];
  for (const [, playlistId] of uploadsPlaylistMap.entries()) {
    let pageToken = "";
    let reachedOld = false;
    while (!reachedOld) {
      let data;
      try {
        data = await apiGet("/playlistItems", token, {
          part: "snippet,contentDetails",
          playlistId,
          maxResults: "50",
          pageToken,
        });
      } catch (err) {
        if (String(err.message || "").includes("playlistNotFound") || String(err.message || "").includes("API 404")) {
          break;
        }
        throw err;
      }
      for (const item of data.items || []) {
        const vid = item?.contentDetails?.videoId;
        const publishedAt = item?.contentDetails?.videoPublishedAt || item?.snippet?.publishedAt;
        if (!vid || !publishedAt) continue;
        if (new Date(publishedAt).getTime() < cutoff) {
          reachedOld = true;
          break;
        }
        results.push({
          videoId: vid,
          title: item?.snippet?.title || "",
          channelTitle: item?.snippet?.videoOwnerChannelTitle || item?.snippet?.channelTitle || "",
          publishedAt,
          thumbnail:
            item?.snippet?.thumbnails?.medium?.url || item?.snippet?.thumbnails?.default?.url || "",
          url: `https://www.youtube.com/watch?v=${vid}`,
        });
      }
      if (!data.nextPageToken || reachedOld) break;
      pageToken = data.nextPageToken;
    }
  }
  const unique = new Set();
  return results.filter((r) => (unique.has(r.videoId) ? false : (unique.add(r.videoId), true)));
}

async function fetchVideoDurations(token, videoIds) {
  const out = new Map();
  for (let i = 0; i < videoIds.length; i += 50) {
    const data = await apiGet("/videos", token, {
      part: "contentDetails",
      id: videoIds.slice(i, i + 50).join(","),
      maxResults: "50",
    });
    (data.items || []).forEach((item) => {
      out.set(item.id, parseISODurationToMinutes(item?.contentDetails?.duration || ""));
    });
  }
  return out;
}

async function getTokenForBackground(settings) {
  const store = await chrome.storage.local.get(["authToken", "authTokenExpiresAt"]);
  if (store.authToken && store.authTokenExpiresAt && Number(store.authTokenExpiresAt) > Date.now() + 60000) {
    return store.authToken;
  }
  const clientId = settings.clientId || DEFAULT_OAUTH_CLIENT_ID;
  const tokenInfo = await getOAuthTokenSilent(clientId);
  await chrome.storage.local.set({
    authToken: tokenInfo.token,
    authTokenExpiresAt: tokenInfo.expiresAt,
  });
  return tokenInfo.token;
}

async function runBackgroundSearch() {
  const data = await chrome.storage.local.get(["settings", "seenVideoIds"]);
  const settings = data.settings || {};
  const criteria = parseCriteria(settings);
  const seen = data.seenVideoIds || {};
  try {
    const token = await getTokenForBackground(settings);
    const cutoffIso = new Date(Date.now() - criteria.daysWindow * 24 * 60 * 60 * 1000).toISOString();
    const channelIds = await fetchSubscriptionChannelIds(token);
    if (!channelIds.length) {
      await chrome.storage.local.set({
        lastResults: [],
        lastCriteria: criteria,
        lastRunAt: Date.now(),
        lastAutoRunAt: Date.now(),
        lastAutoRunStatus: "No subscriptions found.",
      });
      return;
    }
    const playlists = await fetchUploadsPlaylists(token, channelIds);
    const videos = await fetchRecentUploads(token, playlists, cutoffIso);
    const durations = await fetchVideoDurations(token, videos.map((v) => v.videoId));
    const filtered = videos.filter((v) => {
      if (seen[v.videoId]) return false;
      const title = v.title.toLowerCase();
      if (!includesAny(title, criteria.includeKeywords)) return false;
      if (!excludesAll(title, criteria.excludeKeywords)) return false;
      if (!channelAllowed(v.channelTitle, criteria.includeChannels, criteria.excludeChannels)) return false;
      const minutes = durations.get(v.videoId) || 0;
      if (criteria.minDuration != null && minutes < criteria.minDuration) return false;
      if (criteria.maxDuration != null && minutes > criteria.maxDuration) return false;
      v.durationMinutes = Number(minutes.toFixed(2));
      return true;
    });
    sortVideos(filtered, criteria);
    await chrome.storage.local.set({
      lastResults: filtered,
      lastCriteria: criteria,
      lastRunAt: Date.now(),
      lastAutoRunAt: Date.now(),
      lastAutoRunStatus: `Auto search complete: ${filtered.length} result(s).`,
    });
  } catch (err) {
    await chrome.storage.local.set({
      lastAutoRunAt: Date.now(),
      lastAutoRunStatus: `Auto search skipped/failed: ${err.message}`,
    });
  }
}

function ensureAlarm() {
  chrome.alarms.create(HOURLY_ALARM, { periodInMinutes: 60 });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HOURLY_ALARM) {
    runBackgroundSearch();
  }
});
