# Clipping

Pick a stream, get finished vertical clips, post them to YouTube Shorts, and send the best performer to TikTok. Runs on your own computer.

## Start it

```bash
brew install yt-dlp ffmpeg-full whisper-cpp
npm install
npm run build
npm start
```

Open http://localhost:3000 and connect your accounts in Settings, where each one has its steps. YouTube and TikTok open in their own browser window: Google Chrome if you have it, otherwise a copy of Chromium the app downloads the first time. Keep the app running while you want it to post.

## How it works

**Streams.** Recent VODs from big Twitch channels with their views, using Twitch's official API. Search any streamer, or paste a Twitch or YouTube link.

Before you start, choose how many clips to make from each stream, whether to review them or post them automatically, and how many times to post each one. Automatic posts either follow your daily schedule or go up straight away. *Stop posting* on a stream takes back anything that hasn't gone up.

**Finding moments.** There are two ways:

- *Popular viewer clips* (default). Reads every clip viewers made of the stream, groups the ones showing the same moment, and ranks them by views and by how many people clipped it. The moment is then cut fresh from the VOD, so the build-up isn't lost.
- *Search the whole stream.* Combines viewer clips, sudden jumps in volume and the stream's transcript, if one already exists. Finds things nobody clipped. It is also used when a stream has too few viewer clips.

Whole streams are never transcribed. Only the minute or so around each possible clip is, to make its captions.

Press *Make more clips* on a stream to carry on down its list. Moments that are already in a clip are skipped.

**Editing.** A model reads every word and looks at ten frames, then decides whether the moment is worth posting and how to cut it. Anything under your minimum score is dropped. Clips get:

- a layout to suit the picture: camera on top, fill the screen, or full width
- a hook in the first seconds, and captions that highlight each word
- silences removed, unless something loud is happening
- a zoom on the punchline, and even volume

**Posting.** Approved clips go to YouTube, spread across the day. By default they go through YouTube Studio in a browser window you log in to once. If you can use Google Cloud, connecting its API instead is steadier and adds watch time to the results. It starts at 10 a day, adds 5 each day, and waits if YouTube says you've hit a limit. When every clip in a batch has been up for 48 hours, the one with the most views wins, adjusted for watch time once YouTube has it for all of them.

To upload one clip right now, open it, type how many times and press Upload. Every upload gets its own title, description and hashtags, so you can see which wording works. Each is tracked separately and counts towards a batch. **Test TikTok** in the same place fills in TikTok's upload page and stops before posting.

**TikTok.** Opens a window you log in to once. It posts only winners, one a day at most. It checks the video is set to Everyone, waits for TikTok's own content check, and hands over to you if anything looks wrong.

After ten clips have results, what worked and what didn't is given to the model when it picks new ones.

## Where things live

Everything is in `data/`, which git ignores: clips, settings and logins. `.env.example` lists optional overrides.

| File | Job |
|---|---|
| `lib/pipeline.ts` | Runs a stream from start to finish; every step is saved, so it can resume |
| `lib/twitch.ts` | Stream browser and viewer clips |
| `lib/signals.ts`, `lib/detect.ts` | Finding moments |
| `lib/editor.ts` | Judging and planning each clip |
| `lib/render.ts`, `lib/subtitles.ts` | Making the video |
| `lib/publisher.ts` | Posting schedule, results and winners |
| `lib/youtube.ts`, `lib/tiktok.ts` | Posting |

`npm test` checks the logic.

If YouTube asks yt-dlp to prove you're not a bot, export `cookies.txt` from your browser and put it next to `package.json`.
