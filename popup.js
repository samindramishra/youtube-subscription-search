const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const API_BASE = "https://www.googleapis.com/youtube/v3";
const DEFAULT_OAUTH_CLIENT_ID =
  "862907391817-qbg1n6i3fsdli7177iiej4eq91ctnh0r.apps.googleusercontent.com";

const els = {
  clientId: document.getElementById("clientId"),
  includeKeywords: document.getElementById("includeKeywords"),
  excludeKeywords: document.getElementById("excludeKeywords"),
  includeChannels: document.getElementById("includeChannels"),
  excludeChannels: document.getElementById("excludeChannels"),
  windowPreset: document.getElementById("windowPreset"),
  customDays: document.getElementById("customDays"),
  minDuration: document.getElementById("minDuration"),
  maxDuration: document.getElementById("maxDuration"),
  sortBy: document.getElementById("sortBy"),
  searchBtn: document.getElementById("searchBtn"),
  openResultsBtn: document.getElementById("openResultsBtn"),
  clearSeenBtn: document.getElementById("clearSeenBtn"),
  redirectUriHint: document.getElementById("redirectUriHint"),
  status: document.getElementById("status"),
};

function setStatus(text) {
  els.status.textContent = text;
}

function csvToList(value) {
  return (value || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

function parseISODurationToMinutes(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso || "");
  if (!m) return 0;
  const h = Number(m[1] || 0);
  const mm = Number(m[2] || 0);
  const s = Number(m[3] || 0);
  return h * 60 + mm + s / 60;
}

function getDaysWindow() {
  if (els.windowPreset.value === "custom") {
    return Math.max(1, Number(els.customDays.value || 0));
  }
  return Number(els.windowPreset.value);
}

function buildCriteria() {
  const minDuration = els.minDuration.value ? Number(els.minDuration.value) : null;
  const maxDuration = els.maxDuration.value ? Number(els.maxDuration.value) : null;
  return {
    includeKeywords: csvToList(els.includeKeywords.value),
    excludeKeywords: csvToList(els.excludeKeywords.value),
    includeChannels: csvToList(els.includeChannels.value),
    excludeChannels: csvToList(els.excludeChannels.value),
    daysWindow: getDaysWindow(),
    minDuration,
    maxDuration,
    sortBy: els.sortBy.value,
  };
}

async function storageGet(keys) {
  return chrome.storage.local.get(keys);
}

async function storageSet(value) {
  return chrome.storage.local.set(value);
}

async function loadSettings() {
  const data = await storageGet(["settings", "lastResults"]);
  const s = data.settings || {};
  els.clientId.value = s.clientId || DEFAULT_OAUTH_CLIENT_ID;
  els.includeKeywords.value = s.includeKeywords || "";
  els.excludeKeywords.value = s.excludeKeywords || "";
  els.includeChannels.value = s.includeChannels || "";
  els.excludeChannels.value = s.excludeChannels || "";
  els.windowPreset.value = s.windowPreset || "30";
  els.customDays.value = s.customDays || "";
  els.minDuration.value = s.minDuration || "";
  els.maxDuration.value = s.maxDuration || "";
  els.sortBy.value = s.sortBy || "relevance";
  els.customDays.disabled = els.windowPreset.value !== "custom";
  els.openResultsBtn.disabled = !((data.lastResults || []).length);
  els.redirectUriHint.textContent = `OAuth redirect URI: ${chrome.identity.getRedirectURL()}`;
}

async function saveSettings() {
  const payload = {
    clientId: els.clientId.value.trim(),
    includeKeywords: els.includeKeywords.value,
    excludeKeywords: els.excludeKeywords.value,
    includeChannels: els.includeChannels.value,
    excludeChannels: els.excludeChannels.value,
    windowPreset: els.windowPreset.value,
    customDays: els.customDays.value,
    minDuration: els.minDuration.value,
    maxDuration: els.maxDuration.value,
    sortBy: els.sortBy.value,
  };
  await storageSet({ settings: payload });
}

function buildAuthUrl(clientId, redirectUri, state, prompt = "consent") {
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

async function getOAuthToken(clientId) {
  if (!clientId) throw new Error("OAuth Client ID is required.");
  const redirectUri = chrome.identity.getRedirectURL();
  const state = crypto.randomUUID();
  const url = buildAuthUrl(clientId, redirectUri, state);
  const finalUrl = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  if (!finalUrl) throw new Error("OAuth flow did not complete.");
  const hash = finalUrl.split("#")[1] || "";
  const data = new URLSearchParams(hash);
  if (data.get("state") !== state) throw new Error("OAuth state mismatch.");
  if (data.get("error")) throw new Error(`OAuth error: ${data.get("error")}`);
  const token = data.get("access_token");
  if (!token) throw new Error("Missing access token.");
  const expiresIn = Number(data.get("expires_in") || 3600);
  return {
    token,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

async function apiGet(path, token, params = {}) {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${API_BASE}${path}?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`API ${res.status}: ${await res.text()}`);
  }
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
    const batch = channelIds.slice(i, i + 50).join(",");
    const data = await apiGet("/channels", token, {
      part: "contentDetails",
      id: batch,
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
        // Some channels can return stale or inaccessible uploads playlists; skip them.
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
    const batch = videoIds.slice(i, i + 50).join(",");
    const data = await apiGet("/videos", token, {
      part: "contentDetails",
      id: batch,
      maxResults: "50",
    });
    (data.items || []).forEach((item) => {
      out.set(item.id, parseISODurationToMinutes(item?.contentDetails?.duration || ""));
    });
  }
  return out;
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
  for (const k of criteria.includeKeywords) {
    if (title.includes(k)) score += 8;
  }
  for (const k of criteria.excludeKeywords) {
    if (title.includes(k)) score -= 20;
  }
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

async function runSearch() {
  await saveSettings();
  const criteria = buildCriteria();
  const seen = (await storageGet(["seenVideoIds"])).seenVideoIds || {};
  const daysWindow = criteria.daysWindow;
  const cutoffIso = new Date(Date.now() - daysWindow * 24 * 60 * 60 * 1000).toISOString();
  setStatus("Authenticating with YouTube...");
  const tokenInfo = await getOAuthToken(els.clientId.value.trim());
  const token = tokenInfo.token;
  await storageSet({
    authToken: tokenInfo.token,
    authTokenExpiresAt: tokenInfo.expiresAt,
  });
  setStatus("Loading subscriptions...");
  const channelIds = await fetchSubscriptionChannelIds(token);
  if (!channelIds.length) {
    await storageSet({ lastResults: [], lastCriteria: criteria, lastRunAt: Date.now() });
    els.openResultsBtn.disabled = false;
    setStatus("No subscriptions found.");
    return;
  }
  setStatus("Loading channel upload feeds...");
  const playlists = await fetchUploadsPlaylists(token, channelIds);
  setStatus("Loading recent uploads...");
  const videos = await fetchRecentUploads(token, playlists, cutoffIso);
  const durations = await fetchVideoDurations(token, videos.map((v) => v.videoId));
  setStatus("Filtering and sorting...");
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
  const now = Date.now();
  await storageSet({
    lastResults: filtered,
    lastCriteria: criteria,
    lastRunAt: now,
  });
  els.openResultsBtn.disabled = false;
  setStatus(`Done. ${filtered.length} unseen matching videos found.`);
}

els.windowPreset.addEventListener("change", () => {
  els.customDays.disabled = els.windowPreset.value !== "custom";
  saveSettings();
});

[
  els.clientId,
  els.includeKeywords,
  els.excludeKeywords,
  els.includeChannels,
  els.excludeChannels,
  els.customDays,
  els.minDuration,
  els.maxDuration,
  els.sortBy,
].forEach((el) => el.addEventListener("input", saveSettings));

els.searchBtn.addEventListener("click", async () => {
  els.searchBtn.disabled = true;
  els.openResultsBtn.disabled = true;
  try {
    await runSearch();
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    els.searchBtn.disabled = false;
  }
});

els.openResultsBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("results.html") });
});

els.clearSeenBtn.addEventListener("click", async () => {
  els.clearSeenBtn.disabled = true;
  try {
    await storageSet({ seenVideoIds: {} });
    setStatus("Seen history cleared.");
  } catch (err) {
    setStatus(`Error clearing seen history: ${err.message}`);
  } finally {
    els.clearSeenBtn.disabled = false;
  }
});

loadSettings().catch((err) => setStatus(`Error: ${err.message}`));
