# YouTube Subscription Unseen Search (Chrome Extension)

This Chrome extension searches your YouTube subscriptions for videos you have not seen (based on local tracking) and your filter criteria.

It supports:

- Manual search from the extension popup
- Automatic background search every 1 hour (using last saved criteria)
- Results in a separate extension page with direct video links
- Marking results as seen/unseen

## What "unseen" means

YouTube Data API does not provide a direct "never clicked/opened" signal for your account history.

So this extension treats videos as unseen unless they are marked in extension storage by:

- Clicking a video link from the extension results page
- Clicking "Mark all current results as seen"

You can reset tracking with "Clear seen history".

## Features

- OAuth-based access using YouTube Data API v3 (`youtube.readonly`)
- Filter by:
  - Title keywords include/exclude
  - Channel include/exclude
  - Upload window (1 week / 1 month / 1 year / custom days)
  - Duration min/max (minutes)
- Sort by:
  - Relevance
  - Newest first
  - Channel
- Opens results in `results.html` in a new browser tab

## Project files

- `manifest.json` - Extension manifest (MV3)
- `popup.html`, `popup.css`, `popup.js` - Settings + manual search UI
- `results.html`, `results.css`, `results.js` - Results page and seen/unseen actions
- `background.js` - Hourly background search scheduler and worker logic

## Setup

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select this folder: `youtube-subscription-search-extension`

## Google Cloud / OAuth setup

1. Create/select a Google Cloud project
2. Enable **YouTube Data API v3**
3. Configure OAuth consent screen and add yourself as test user (if app is in testing)
4. Create OAuth Client ID (Web application recommended for this flow)
5. Add authorized redirect URI:
   - `https://<YOUR_EXTENSION_ID>.chromiumapp.org/`
6. Use that client ID in the popup (a default is already prefilled in code, but you can override)

## How to use

1. Open popup
2. Set filters and sort preferences
3. Click **Search**
4. Click **Open results page**
5. Open videos from the result list or use bulk seen/unseen actions

## Background hourly search

- Runs every 60 minutes via `chrome.alarms`
- Reuses the last saved criteria
- Attempts to reuse/refresh OAuth token silently
- Updates stored results so the results page reflects latest automatic run

If silent OAuth cannot complete (for example, re-consent required), background run is skipped and manual search still works.

## Notes

- No push notifications are sent.
- API quota and OAuth restrictions depend on your Google Cloud project configuration.

## Demo video reference

Add your walkthrough recording link here after recording:

- Demo video: `https://youtu.be/Wy1fJKEvwFM`
- Recording date: `04/10/2026`
- Extension version: `1.0.0`

Suggested walkthrough flow for the video:

1. Open extension popup
2. Show filters + OAuth client ID
3. Run manual search
4. Open results page
5. Mark all seen / mark all unseen
6. Show background hourly behavior by checking updated results after an hour
