function formatDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toLocaleString();
}

function formatCriteria(criteria) {
  if (!criteria) return "";
  return `Window: last ${criteria.daysWindow} day(s), sort: ${criteria.sortBy}`;
}

async function loadData() {
  return chrome.storage.local.get(["lastResults", "lastCriteria", "lastRunAt", "seenVideoIds"]);
}

async function markSeen(videoId) {
  const data = await chrome.storage.local.get(["seenVideoIds"]);
  const seen = data.seenVideoIds || {};
  seen[videoId] = Date.now();
  await chrome.storage.local.set({ seenVideoIds: seen });
}

async function markAllSeen(results) {
  const data = await chrome.storage.local.get(["seenVideoIds"]);
  const seen = data.seenVideoIds || {};
  const now = Date.now();
  results.forEach((item) => {
    if (item?.videoId) seen[item.videoId] = now;
  });
  await chrome.storage.local.set({ seenVideoIds: seen });
}

async function markAllUnseen(results) {
  const data = await chrome.storage.local.get(["seenVideoIds"]);
  const seen = data.seenVideoIds || {};
  results.forEach((item) => {
    if (item?.videoId && seen[item.videoId]) delete seen[item.videoId];
  });
  await chrome.storage.local.set({ seenVideoIds: seen });
}

function renderItem(item) {
  const container = document.createElement("article");
  container.className = "item";

  const thumb = document.createElement("img");
  thumb.src = item.thumbnail || "";
  thumb.alt = item.title || "thumbnail";

  const detail = document.createElement("div");
  const link = document.createElement("a");
  link.className = "title";
  link.href = item.url;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = item.title || "(untitled)";
  link.addEventListener("click", () => {
    markSeen(item.videoId).catch(() => {});
  });

  const meta = document.createElement("div");
  meta.className = "meta-line";
  const mins = Number(item.durationMinutes || 0).toFixed(2);
  meta.textContent = `${item.channelTitle} | ${formatDate(item.publishedAt)} | ${mins} min`;

  detail.appendChild(link);
  detail.appendChild(meta);
  container.appendChild(thumb);
  container.appendChild(detail);
  return container;
}

async function init() {
  const { lastResults, lastCriteria, lastRunAt } = await loadData();
  const list = document.getElementById("list");
  const meta = document.getElementById("meta");
  const markAllSeenBtn = document.getElementById("markAllSeenBtn");
  const markAllUnseenBtn = document.getElementById("markAllUnseenBtn");
  const actionsStatus = document.getElementById("actionsStatus");

  const runText = lastRunAt ? `Last run: ${new Date(lastRunAt).toLocaleString()}` : "No previous search.";
  meta.textContent = `${runText} ${formatCriteria(lastCriteria)}`.trim();

  const results = lastResults || [];
  markAllSeenBtn.disabled = !results.length;
  markAllUnseenBtn.disabled = !results.length;

  markAllSeenBtn.addEventListener("click", async () => {
    markAllSeenBtn.disabled = true;
    markAllUnseenBtn.disabled = true;
    actionsStatus.textContent = "Marking all current results as seen...";
    try {
      await markAllSeen(results);
      actionsStatus.textContent = `Done. Marked ${results.length} video(s) as seen.`;
    } catch (err) {
      actionsStatus.textContent = `Error: ${err.message}`;
    } finally {
      markAllSeenBtn.disabled = false;
      markAllUnseenBtn.disabled = false;
    }
  });

  markAllUnseenBtn.addEventListener("click", async () => {
    markAllSeenBtn.disabled = true;
    markAllUnseenBtn.disabled = true;
    actionsStatus.textContent = "Marking all current results as unseen...";
    try {
      await markAllUnseen(results);
      actionsStatus.textContent = `Done. Marked ${results.length} video(s) as unseen.`;
    } catch (err) {
      actionsStatus.textContent = `Error: ${err.message}`;
    } finally {
      markAllSeenBtn.disabled = false;
      markAllUnseenBtn.disabled = false;
    }
  });

  if (!results.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No matching videos found. Run Search from the extension popup.";
    list.appendChild(empty);
    return;
  }

  results.forEach((item) => list.appendChild(renderItem(item)));
}

init().catch((err) => {
  const list = document.getElementById("list");
  const div = document.createElement("div");
  div.className = "empty";
  div.textContent = `Error loading results: ${err.message}`;
  list.appendChild(div);
});
