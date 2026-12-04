# VERSE WARS — Multiverse Squad Auction

> **One Arena. Multiple Universes. Endless Possibilities.**

A real-time multiplayer squad auction and battle-rating web game built by independent game developer **RAGHU RAM**. Captains draft fighters from 12 iconic universes under a shared budget, manage live countdown timers, gamble on hidden blind lots, and compete for the highest composite squad power verdict.

---

## Core Features

- **12 Universes & 288 Fighters (24 per Universe)**: Live portrait caching via AniList GraphQL, Akabab Superhero API, Wikipedia REST API, and Fandom API with `localStorage` persistence (`vw_portrait_cache_v3`).
- **Real-Time Multiplayer Synchronization**: Powered by Firebase Cloud Firestore (`runTransaction` atomic bidding/lot updates) with Firebase Anonymous Auth and an offline `localStorage` + `BroadcastChannel` fallback.
- **Configurable Auction & Pool Rules**: Configure Team Count (2–6), Squad Size (3–6), Pool Size (auto-clamped to universe constraints), Team Budget, Bid Increment Step, Countdown Timer, and **Blind Bidding Lots** (1–3 mystery slots kept hidden until sold).
- **Instant Pass Resolution**: Lots auto-resolve immediately when every active contender passes or only one bidder remains—no waiting for the timer to drain.
- **Role-Based Room Protection**: Back-navigation (`popstate`), in-app Leave buttons, and tab-close (`beforeunload`) trigger role-specific confirmation modals (`Close Room` for Host, `Leave Room` for Joined Players).
- **Post-Draft Battle Verdict & 24h Local History**: Composite Battle Power scoring (`OVR + Tactical Synergy`), Tournament MVP, Best Value Steal, head-to-head category breakdown, and 24-hour captain profile & match history saved locally.
- **Security Hardening**: Server-side [firestore.rules](firestore.rules), HTML-escaped dynamic DOM rendering (`escapeHtml`), and HTTP security headers in [vercel.json](vercel.json).

---

## Featured Universes

| Category | Universes | Characters |
| --- | --- | --- |
| **Marvel & DC** | MCU, DCU, X-Men | 72 (24 each) |
| **Anime & Manga** | Naruto, Bleach, One Piece, Black Clover, Jujutsu Kaisen, Demon Slayer, Dragon Ball, One Punch Man | 192 (24 each) |
| **Indie & Series** | The Boys | 24 |

---

## Repository Structure

```text
VERSE WARS/
├── index.html                                 # Entry redirect to main application
├── verse_wars_multiverse_auction_arena.html   # Complete game UI, styles, state, & Firebase client
├── firestore.rules                            # Production Firestore Security Rules
├── vercel.json                                # Vercel HTTP security headers config
├── .github/workflows/ci.yml                   # Syntax & dataset integrity CI workflow
├── LICENSE                                    # MIT License (code only)
└── README.md
```

---

## Tech Stack

- **Frontend**: HTML5, Tailwind CSS (CDN), Vanilla JavaScript (`type="module"`)
- **Typography**: Google Fonts (`Bebas Neue`, `Inter`, `JetBrains Mono`)
- **Backend & Sync**: Firebase Authentication (Anonymous) & Cloud Firestore Transactions
- **Hosting**: Vercel Static Deployment

---

## Local Development

Run any static HTTP server from the repository root (note: ES modules and local origin storage require serving over HTTP rather than `file://`):

```bash
python -m http.server 3000 --bind 127.0.0.1
```

Then open `http://127.0.0.1:3000/` in your browser.

---

## Firebase & Deployment Setup

1. **Publish Firestore Security Rules**:
   - Open **Firebase Console → Firestore Database → Rules**.
   - Paste the full contents of [`firestore.rules`](firestore.rules) and click **Publish**.
2. **Restrict API Key (Recommended)**:
   - In **Google Cloud Console → APIs & Services → Credentials**, restrict the Firebase Web API key to your deployed Vercel domain via HTTP referrers and scope it to Firebase Auth & Firestore APIs.
3. **Deploy**:
   - Push to `main` to trigger automatic static deployment on Vercel with security headers from [`vercel.json`](vercel.json).

---

## Credits & Intellectual Property Disclaimer

- **Creator & Developer**: **RAGHU RAM** — *Independent Game Developer (2026)*
- All third-party franchise acknowledgements are listed inside the in-app **Credits & Acknowledgements** page (`#credits`).

> **VERSE WARS** is an independent, unofficial fan-created gaming project. All character names, franchise titles, artwork, images, logos, trademarks, and other intellectual property featured in VERSE WARS belong to their respective creators and rights holders. VERSE WARS does not claim ownership of third-party intellectual property and is not officially affiliated with, sponsored by, or endorsed by any featured franchise or rights holder. Attribution does not imply permission or a licence to use copyrighted material.
