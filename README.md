# LittleSpark Studio

Printable activities for kids, made from a couple of prompts:

- **Coloring pages**: describe a picture and Gemini draws bold black line art, with a matching fun fact. Five built-in scenes work with no AI at all.
- **Tracing sheets**: name practice, A–Z, a–z, 1–20, or words about any topic, on handwriting lines (top line, dashed middle, red base line).
- **Bedtime stories**: a 4-page story using the child's name, with a cover and a picture on every page. Pages after the cover are drawn using the cover as a reference, so the characters stay the same.

Every page is drawn on a canvas at US Letter size (8.5 × 11 in), so the preview matches the downloaded PDF exactly.

Live at https://littlespark.hsfinest.com

## How it works

`server.js` is a small Node server with no dependencies. It serves `public/index.html` and proxies four endpoints to the Gemini API, so the API key never reaches the browser:

| Endpoint | What it does |
| --- | --- |
| `POST /api/coloring` | Line-art image (3:4) plus a title and fun fact |
| `POST /api/story` | Story text as JSON: title, character look, scenes, 4 pages, reflection |
| `POST /api/illustration` | One story picture (16:9), optionally matched to a reference image |
| `POST /api/words` | 6 easy words about a topic for tracing |

## Settings (environment variables)

| Name | Default | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | (required) | From Google AI Studio. Each picture is billed to this key. |
| `GEMINI_IMAGE_MODEL` | `gemini-3.1-flash-image` | Change here if Google renames the image model. |
| `GEMINI_TEXT_MODEL` | `gemini-3-flash-preview` | Used for stories, titles and words. |
| `HOURLY_IMAGES_PER_IP` | `25` | Pictures one visitor can make per hour. |
| `DAILY_IMAGE_LIMIT` | `300` | Pictures the whole site can make per day (UTC), to cap the bill. |

The limits are kept in memory, so they reset when the server restarts.

## Run locally

```bash
GEMINI_API_KEY=your-key node server.js
```

Then open http://localhost:3000.

## Test

```bash
npm test
```

The test starts a fake Gemini API, so it needs no key.

## Deploy on Render

1. New → Blueprint, pick this repo (it reads `render.yaml`), and enter `GEMINI_API_KEY` when asked.
2. Add the custom domain `littlespark.hsfinest.com` to the service.
3. In DNS for hsfinest.com, add a CNAME record `littlespark` pointing to the service's `onrender.com` address.
