# Mayank's Midnight Dreamhouse ✨

A cozy New Year interactive web experience with a mini-game, memory quiz, New Year letter, and a live Duo Queue lobby.

## Routes

- `/` — Original Midnight Dreamhouse experience (preserved untouched).
- `/v3` — Dreamhouse V3 with a **name-first entry gate** and a **real, persistent live Duo Queue** backed by Vercel Functions + Vercel Blob (`/api/queue`).

## Architecture

```
index.html        -> Original homepage (untouched)
v3/index.html     -> V3 page with name gate + real-time Duo Queue UI
api/queue.js      -> Serverless REST API (GET, POST, DELETE) backed by @vercel/blob
```
