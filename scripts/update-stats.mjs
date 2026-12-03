// Refreshes data/stats.json (and the top stills in data/posts.json) every day.
// Runs on GitHub Actions (.github/workflows/update-stats.yml).
// If a platform isn't connected yet or a call fails, its previous numbers are kept.
//
// Env vars (set as GitHub secrets):
//   META_TOKEN                              Permanent system-user key from the
//                                           "Khalil and Casie Underwood" business portfolio.
//                                           Covers both @khalilandcasie and the KhalilCasie Page.
//   FB_PAGE_ID, IG_USER_ID                  Optional. Found automatically from META_TOKEN.
//   TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET TikTok developer app
//   TIKTOK_REFRESH_TOKEN                    From connecting the TikTok account once
//
// TikTok rotates its key; new ones are written to .tokens.env so the workflow saves them.

import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";

const STATS = new URL("../data/stats.json", import.meta.url);
const POSTS = new URL("../data/posts.json", import.meta.url);
const AUTO_DIR = new URL("../images/auto/", import.meta.url);
const TOKENS_OUT = new URL("../.tokens.env", import.meta.url);
const GRAPH = "https://graph.facebook.com/v21.0";
const RECENT = 20; // posts used for averages
const TOP_STILLS = 5;

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const round = (n, d = 4) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const fmtNum = (n) => Math.round(n).toLocaleString("en-US");

async function json(url, opts) {
  const r = await fetch(url, opts);
  const body = await r.json().catch(() => ({}));
  const apiError = typeof body.error === "string" || (body.error?.code && body.error.code !== "ok");
  if (!r.ok || apiError) {
    // Never print the URL's query string: it contains the access key.
    throw new Error(`${r.status} ${url.split("?")[0]} ${JSON.stringify(body.error ?? body)}`);
  }
  return body;
}

// ---------- Meta (Instagram + Facebook Page) ----------
// One permanent key reaches both. Find the Page, its Page key, and the linked Instagram account.
let meta; // { token, pageId, pageToken, igId }
async function metaSetup() {
  if (meta !== undefined) return meta;
  const token = process.env.META_TOKEN;
  if (!token) return (meta = null);
  const pages = await json(`${GRAPH}/me/accounts?fields=id,name,access_token,instagram_business_account&access_token=${token}`);
  const list = pages.data || [];
  const page = list.find((p) => p.id === process.env.FB_PAGE_ID) || list[0];
  meta = {
    token,
    pageId: page?.id || process.env.FB_PAGE_ID,
    pageToken: page?.access_token || token,
    igId: process.env.IG_USER_ID || page?.instagram_business_account?.id,
  };
  console.log(`Meta: Page ${page?.name || meta.pageId || "not found"}, Instagram ${meta.igId ? "found" : "not found"}`);
  return meta;
}

async function instagram() {
  const m = await metaSetup();
  if (!m?.igId) return null;
  const { igId: id, token } = m;

  const me = await json(`${GRAPH}/${id}?fields=username,followers_count,media_count&access_token=${token}`);
  const media = await json(`${GRAPH}/${id}/media?fields=id,like_count,comments_count,media_type&limit=${RECENT}&access_token=${token}`);
  const posts = media.data || [];

  // Views and shares per post (skipped quietly where Instagram doesn't provide them)
  for (const p of posts) {
    try {
      const ins = await json(`${GRAPH}/${p.id}/insights?metric=views,shares&access_token=${token}`);
      for (const x of ins.data || []) p[x.name] = x.values?.[0]?.value ?? x.total_value?.value;
    } catch { /* not available for this post */ }
  }

  // Account-level views and reach over the last 30 days
  const totals = {};
  try {
    const until = Math.floor(Date.now() / 1000);
    const since = until - 30 * 86400;
    const ins = await json(`${GRAPH}/${id}/insights?metric=views,reach&period=day&metric_type=total_value&since=${since}&until=${until}&access_token=${token}`);
    for (const x of ins.data || []) totals[x.name] = x.total_value?.value;
  } catch (e) {
    console.warn("Instagram account insights skipped:", e.message);
  }

  // New followers gained over the last 30 days (Instagram reports this per day)
  let newFollowers30d;
  try {
    const until = Math.floor(Date.now() / 1000);
    const since = until - 30 * 86400;
    const fc = await json(`${GRAPH}/${id}/insights?metric=follower_count&period=day&since=${since}&until=${until}&access_token=${token}`);
    const vals = (fc.data?.[0]?.values || []).map((v) => v.value).filter((v) => typeof v === "number");
    if (vals.length) newFollowers30d = sum(vals);
  } catch (e) {
    console.warn("Instagram follower growth skipped:", e.message);
  }

  const eng = (p) => (p.like_count || 0) + (p.comments_count || 0) + (p.shares || 0);
  const withViews = posts.filter((p) => typeof p.views === "number" && p.views > 0);
  return {
    followers: me.followers_count,
    posts: me.media_count,
    views30d: totals.views,
    reach30d: totals.reach,
    newFollowers30d,
    avgViews: withViews.length ? Math.round(avg(withViews.map((p) => p.views))) : undefined,
    avgEngagements: posts.length ? Math.round(avg(posts.map(eng))) : undefined,
    // Engagement rate = (likes + comments + shares) / views, over recent posts that report views
    engagementRate: withViews.length
      ? round(sum(withViews.map(eng)) / sum(withViews.map((p) => p.views)))
      : undefined,
  };
}

async function facebook() {
  const m = await metaSetup();
  if (!m?.pageId) return null;
  const { pageId: id, pageToken: token } = m;

  const page = await json(`${GRAPH}/${id}?fields=followers_count,fan_count&access_token=${token}`);
  // A 0 almost always means Meta withheld the number, not that the Page has no followers.
  let followers = page.followers_count || page.fan_count || undefined;
  if (!followers) console.warn("Facebook: follower count not available (got 0); keeping the previous value.");

  // Meta renames Page metrics often, so try each name and keep whatever answers.
  const metric = async (names) => {
    for (const name of names) {
      try {
        const r = await json(`${GRAPH}/${id}/insights?metric=${name}&period=days_28&access_token=${token}`);
        const values = r.data?.[0]?.values || [];
        const v = values[values.length - 1]?.value;
        if (typeof v === "number") return v;
      } catch { /* try the next name */ }
    }
    return undefined;
  };
  const views30d = await metric(["page_media_view", "page_impressions"]);
  const reach30d = await metric(["page_impressions_unique"]);

  let engagementRate, avgEngagements;
  try {
    const posts = await json(`${GRAPH}/${id}/posts?fields=reactions.summary(true),comments.summary(true),shares&limit=${RECENT}&access_token=${token}`);
    const eng = (posts.data || []).map((p) =>
      (p.reactions?.summary?.total_count || 0) + (p.comments?.summary?.total_count || 0) + (p.shares?.count || 0));
    if (eng.length) {
      avgEngagements = Math.round(avg(eng));
      if (followers) engagementRate = round(avg(eng) / followers);
    }
  } catch (e) {
    console.warn("Facebook posts skipped:", e.message);
  }

  return { followers, views30d, reach30d, avgEngagements, engagementRate };
}

// ---------- TikTok ----------
async function tiktok() {
  const { TIKTOK_CLIENT_KEY: key, TIKTOK_CLIENT_SECRET: secret, TIKTOK_REFRESH_TOKEN: refresh } = process.env;
  if (!key || !secret || !refresh) return null;

  // Access keys last 24h, so get a fresh one from the refresh key each run.
  const tok = await json("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: key, client_secret: secret, grant_type: "refresh_token", refresh_token: refresh }),
  });
  if (tok.refresh_token && tok.refresh_token !== refresh) {
    await appendFile(TOKENS_OUT, `TIKTOK_REFRESH_TOKEN=${tok.refresh_token}\n`);
  }
  const auth = { Authorization: `Bearer ${tok.access_token}` };

  const info = await json("https://open.tiktokapis.com/v2/user/info/?fields=follower_count,likes_count,video_count", { headers: auth });
  const u = info.data.user;

  let videos = [];
  try {
    const list = await json("https://open.tiktokapis.com/v2/video/list/?fields=id,view_count,like_count,comment_count,share_count", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ max_count: RECENT }),
    });
    videos = list.data?.videos || [];
  } catch (e) {
    console.warn("TikTok video list skipped:", e.message);
  }

  const views = videos.map((v) => v.view_count || 0);
  const eng = videos.map((v) => (v.like_count || 0) + (v.comment_count || 0) + (v.share_count || 0));
  const totalViews = sum(views);
  return {
    followers: u.follower_count,
    likes: u.likes_count,
    posts: u.video_count,
    avgViews: videos.length ? Math.round(avg(views)) : undefined,
    avgEngagements: videos.length ? Math.round(avg(eng)) : undefined,
    engagementRate: totalViews ? round(sum(eng) / totalViews) : undefined,
  };
}

// ---------- Top 5 stills (photo and carousel posts), picked automatically ----------
// Looks at roughly the last 200 Instagram posts, keeps photos and carousels, ranks them by
// views (or likes + comments when views aren't available), and saves the top 5 with covers.
async function instagramTopStills() {
  const m = await metaSetup();
  if (!m?.igId) return [];
  const { igId: id, token } = m;

  const fields = "id,media_type,caption,permalink,media_url,thumbnail_url,like_count,comments_count,timestamp";
  let next = `${GRAPH}/${id}/media?fields=${fields}&limit=50&access_token=${token}`;
  const all = [];
  for (let page = 0; next && page < 4; page++) {
    const r = await json(next);
    all.push(...(r.data || []));
    next = r.paging?.next;
  }
  const stills = all.filter((p) => p.media_type === "IMAGE" || p.media_type === "CAROUSEL_ALBUM");
  if (!stills.length) return [];

  // Only ask for views on the 25 most-liked, to keep the number of calls small.
  const eng = (p) => (p.like_count || 0) + (p.comments_count || 0);
  const candidates = stills.sort((a, b) => eng(b) - eng(a)).slice(0, 25);
  for (const p of candidates) {
    try {
      const ins = await json(`${GRAPH}/${p.id}/insights?metric=views,shares&access_token=${token}`);
      for (const x of ins.data || []) p[x.name] = x.values?.[0]?.value ?? x.total_value?.value;
    } catch { /* insights not available for this post */ }
  }
  const score = (p) => (typeof p.views === "number" ? p.views : eng(p));
  const top = candidates.sort((a, b) => score(b) - score(a)).slice(0, TOP_STILLS);

  await mkdir(AUTO_DIR, { recursive: true });
  const out = [];
  for (const [i, p] of top.entries()) {
    const src = p.media_url || p.thumbnail_url;
    let image = "";
    if (src) {
      try {
        const res = await fetch(src);
        if (res.ok) {
          const file = `still-${i + 1}.jpg`;
          await writeFile(new URL(file, AUTO_DIR), Buffer.from(await res.arrayBuffer()));
          image = `images/auto/${file}`;
        }
      } catch (e) {
        console.warn("Couldn't download a cover image:", e.message);
      }
    }
    let caption = (p.caption || "").split("\n")[0].trim();
    if (caption.length > 90) caption = caption.slice(0, 88).trimEnd() + "…";
    const stats = [[fmtNum(p.like_count || 0), "Likes"]];
    if (typeof p.shares === "number") stats.push([fmtNum(p.shares), "Shares"]);
    else stats.push([fmtNum(p.comments_count || 0), "Comments"]);
    out.push({
      url: p.permalink,
      image,
      ...(typeof p.views === "number" ? { views: p.views } : { label: p.media_type === "CAROUSEL_ALBUM" ? "Carousel" : "Photo" }),
      text: caption ? `“${caption}”` : "",
      stats,
    });
  }
  return out;
}

// ---------- Run ----------
const stats = JSON.parse(await readFile(STATS, "utf8"));
stats.platforms ??= {};
let changed = false;

try {
  await metaSetup();
} catch (e) {
  console.error("Meta connection failed, keeping previous Instagram and Facebook numbers:", e.message);
  meta = null;
}

// Facebook is skipped: the couples audience is on Khalil's personal profile, which Meta doesn't
// let outside sites read. Its numbers are entered by hand in data/profile.json ("manualStats").
for (const [name, fn] of Object.entries({ instagram, tiktok })) {
  try {
    const fresh = await fn();
    if (!fresh) { console.log(`${name}: not connected, keeping previous numbers`); continue; }
    const clean = Object.fromEntries(Object.entries(fresh).filter(([, v]) => v != null));
    stats.platforms[name] = { ...stats.platforms[name], ...clean };
    changed = true;
    console.log(`${name}:`, clean);
  } catch (e) {
    console.error(`${name} failed, keeping previous numbers:`, e.message);
  }
}

if (changed) {
  stats.updatedAt = new Date().toISOString();
  await writeFile(STATS, JSON.stringify(stats, null, 2) + "\n");
}

try {
  const stills = await instagramTopStills();
  if (stills.length) {
    const posts = JSON.parse(await readFile(POSTS, "utf8"));
    if (posts.autoStills !== false) {
      posts.stills = stills;
      posts.stillsUpdatedAt = new Date().toISOString();
      // Keep the "biggest post" number current
      const top = Math.max(...stills.map((s) => s.views || 0));
      if (top > (stats.platforms.instagram?.topPostViews || 0)) {
        stats.platforms.instagram = { ...stats.platforms.instagram, topPostViews: top };
        await writeFile(STATS, JSON.stringify(stats, null, 2) + "\n");
      }
      await writeFile(POSTS, JSON.stringify(posts, null, 2) + "\n");
      console.log(`Top stills updated (${stills.length}).`);
    }
  }
} catch (e) {
  console.error("Top stills failed, keeping the current ones:", e.message);
}

// ---------- Views check (log only, changes nothing on the site) ----------
// Compares Instagram's 30-day views with the app's dashboard, using full Las Vegas days.
function vegasMidnight(daysAgo, now = new Date()) {
  const part = (d, o) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", ...o }).format(d);
  const [y, m, d] = part(now, { year: "numeric", month: "2-digit", day: "2-digit" }).split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d - daysAgo));
  for (const h of [7, 8]) { // UTC-7 in summer, UTC-8 in winter
    const t = new Date(day.getTime() + h * 3600e3);
    if (Number(part(t, { hour: "2-digit", hourCycle: "h23" })) === 0) return t.getTime() / 1000;
  }
}
async function viewsCheck() {
  const m = await metaSetup();
  if (!m?.igId) return;
  const ask = async (since, until, extra = "") => {
    const r = await json(`${GRAPH}/${m.igId}/insights?metric=views&period=day&metric_type=total_value${extra}&since=${since}&until=${until}&access_token=${m.token}`);
    return r.data?.[0]?.total_value;
  };
  const start = vegasMidnight(30), end = vegasMidnight(0);
  const tries = [["full days", start, end, ""], ["full days + today", start, end + 86400 > Date.now() / 1000 ? Math.floor(Date.now() / 1000) : end, ""],
    ["by post type", start, end, "&breakdown=media_product_type"], ["by follower type", start, end, "&breakdown=follow_type"]];
  for (const [name, a, b, extra] of tries) {
    try {
      const v = await ask(a, b, extra);
      const parts = (v?.breakdowns?.[0]?.results || []).map((x) => `${x.dimension_values.join("/")}=${fmtNum(x.value)}`).join(", ");
      console.log(`views check, ${name}:`, v?.value == null ? "n/a" : fmtNum(v.value), parts);
    } catch (e) { console.log(`views check, ${name}: failed`, e.message); }
  }
  let total = 0;
  const days = [];
  for (let i = 30; i >= 1; i--) {
    try {
      const v = (await ask(vegasMidnight(i), vegasMidnight(i - 1)))?.value ?? 0;
      total += v;
      days.push(`${new Date(vegasMidnight(i) * 1000).toISOString().slice(5, 10)}=${fmtNum(v)}`);
    } catch (e) { days.push(`day -${i} failed`); }
  }
  console.log("views check, each day added up:", fmtNum(total));
  console.log("views check, days:", days.join("  "));
}
try { await viewsCheck(); } catch (e) { console.log("views check failed:", e.message); }
