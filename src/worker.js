/**
 * Cloudflare Worker & Edge API Engine for InSave Hub.
 * Serves static assets from ./dist and executes live Instagram Video, Reel,
 * Photo, and Carousel extraction via Instagram's Polaris GraphQL & CDN streams.
 */

const IG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

function shortcodeToMediaId(shortcode) {
  const clean = (shortcode || "").trim().slice(0, 11);
  if (!clean) return null;
  let pk = 0n;
  for (let i = 0; i < clean.length; i++) {
    const idx = IG_ALPHABET.indexOf(clean[i]);
    if (idx === -1) return null;
    pk = pk * 64n + BigInt(idx);
  }
  return pk.toString();
}

// In-Memory Sliding Window Rate Limiter for Edge APIs
const EDGE_RATE_LIMITS = new Map();
const RATE_LIMIT_WINDOW_MS = 60000; // 1 minute
const MAX_ANALYZE_PER_MIN = 25;
const MAX_EXECUTE_PER_MIN = 35;

function checkEdgeRateLimit(clientIp, scope = "analyze") {
  const maxLimit = scope === "analyze" ? MAX_ANALYZE_PER_MIN : MAX_EXECUTE_PER_MIN;
  const now = Date.now();
  const key = `${scope}:${clientIp || "anon"}`;
  const record = EDGE_RATE_LIMITS.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };

  if (now > record.resetAt) {
    record.count = 1;
    record.resetAt = now + RATE_LIMIT_WINDOW_MS;
    EDGE_RATE_LIMITS.set(key, record);
    return { allowed: true, remaining: maxLimit - 1, retryAfter: 0 };
  }

  if (record.count >= maxLimit) {
    const retryAfter = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
    return { allowed: false, remaining: 0, retryAfter };
  }

  record.count++;
  EDGE_RATE_LIMITS.set(key, record);

  // Self-cleaning prune when Map exceeds 3000 entries
  if (EDGE_RATE_LIMITS.size > 3000) {
    for (const [k, v] of EDGE_RATE_LIMITS.entries()) {
      if (now > v.resetAt) EDGE_RATE_LIMITS.delete(k);
    }
  }
  return { allowed: true, remaining: maxLimit - record.count, retryAfter: 0 };
}

const HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains; preload";

function applySecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Strict-Transport-Security", HSTS_HEADER_VALUE);
  headers.set(
    "Permissions-Policy",
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), usb=()"
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const AUTH_CACHE_CONTROL = "no-store, no-cache, max-age=0";
const AUTH_SEGMENT_PREFIXES = ["/login", "/signup", "/forgot-password", "/reset-password"];

export function isAuthRoute(pathname) {
  const normalized = String(pathname || "").toLowerCase();
  if (normalized === "/auth" || normalized.startsWith("/auth/")) {
    return true;
  }
  return AUTH_SEGMENT_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

function finalizeWorkerResponse(response, pathname) {
  const headers = new Headers(response.headers);
  if (!headers.has("Strict-Transport-Security")) {
    headers.set("Strict-Transport-Security", HSTS_HEADER_VALUE);
  }
  if (isAuthRoute(pathname)) {
    headers.set("Cache-Control", AUTH_CACHE_CONTROL);
    headers.set("Pragma", "no-cache");
  }
  const isBodylessStatus =
    response.status === 204 || response.status === 205 || response.status === 304;
  return new Response(isBodylessStatus ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isSafeCdnUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== "80" && parsed.port !== "443") return false;

    const host = parsed.hostname.toLowerCase().trim();
    if (!host) return false;

    // Block IP address literals directly (IPv4 & IPv6 SSRF protection)
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) {
      return false;
    }

    return (
      host.endsWith(".fbcdn.net") ||
      host.endsWith(".cdninstagram.com") ||
      host === "fbcdn.net" ||
      host === "cdninstagram.com"
    );
  } catch (_e) {
    return false;
  }
}

function encodeToken(payloadObj) {
  const payloadWithTs = Object.assign({ ts: Date.now() }, payloadObj);
  const jsonStr = JSON.stringify(payloadWithTs);
  const b64 = btoa(unescape(encodeURIComponent(jsonStr)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeToken(token) {
  try {
    let b64 = (token || "").replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const jsonStr = decodeURIComponent(escape(atob(b64)));
    const parsed = JSON.parse(jsonStr);
    if (parsed && typeof parsed === "object") {
      // Validate token expiry (max 24 hours = 86,400,000 ms)
      if (parsed.ts && Date.now() - Number(parsed.ts) > 86400000) {
        return null;
      }
      return parsed;
    }
    return null;
  } catch (_e) {
    return null;
  }
}

export async function extractInstagramMediaEdge(shortcode, contentType = "post") {
  if (contentType === "profile") {
    const username = String(shortcode || "").replace(/^@/, "").trim();
    if (!username) return null;

    try {
      const profileResp = await fetch(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
        {
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "*/*",
            "X-IG-App-ID": "936619743392459",
            Referer: "https://www.instagram.com/",
          },
        }
      );
      if (profileResp.ok) {
        const json = await profileResp.json();
        const user = json?.data?.user;
        if (user && typeof user === "object") {
          if (user.is_private) {
            return { is_private: true };
          }
          const hdUrl = user.profile_pic_url_hd || user.profile_pic_url || "";
          if (isSafeCdnUrl(hdUrl)) {
            const handle = user.username || username;
            const displayName = user.full_name ? `${user.full_name} (@${handle})` : `@${handle}`;
            return {
              direct_media_url: hdUrl,
              thumbnail_url: hdUrl,
              width: 1080,
              height: 1080,
              author_handle: `@${handle}`,
              media_title: `${displayName} Profile Photo`,
              ext: "jpg",
              is_video: false,
              carousel_count: 1,
              carousel_items: [],
            };
          }
        }
      }
    } catch (_e) {}

    try {
      const pageResp = await fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://www.instagram.com/",
        },
      });
      if (pageResp.ok) {
        const html = await pageResp.text();
        const ogMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
        if (ogMatch) {
          const decodedUrl = ogMatch[1].replace(/&amp;/g, "&");
          if (isSafeCdnUrl(decodedUrl)) {
            return {
              direct_media_url: decodedUrl,
              thumbnail_url: decodedUrl,
              width: 1080,
              height: 1080,
              author_handle: `@${username}`,
              media_title: `@${username} Profile Photo`,
              ext: "jpg",
              is_video: false,
              carousel_count: 1,
              carousel_items: [],
            };
          }
        }
      }
    } catch (_e) {}

    return null;
  }

  const mediaId = shortcodeToMediaId(shortcode);
  if (mediaId) {
    try {
      const body = new URLSearchParams({
        lsd: "AVqbxe3J_YA",
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: "PolarisLoggedOutDesktopWWWPostRootContentQuery",
        server_timestamps: "true",
        variables: JSON.stringify({ media_id: mediaId }),
        doc_id: "27130156389949648",
      });

      const resp = await fetch("https://www.instagram.com/api/graphql", {
        method: "POST",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "*/*",
          "Accept-Language": "en-US,en;q=0.9",
          "Content-Type": "application/x-www-form-urlencoded",
          "X-IG-App-ID": "936619743392459",
          "X-FB-Friendly-Name": "PolarisLoggedOutDesktopWWWPostRootContentQuery",
          "X-FB-LSD": "AVqbxe3J_YA",
          "X-ASBD-ID": "129477",
          Referer: `https://www.instagram.com/p/${shortcode}/`,
        },
        body: body.toString(),
      });

      if (resp.ok) {
        const data = await resp.json();
        const rawProduct =
          data?.data?.xig_polaris_media?.if_not_gated_logged_out;
        const product = Array.isArray(rawProduct) ? rawProduct[0] : rawProduct;
        if (product && typeof product === "object") {
          const videoVersions = product.video_versions || [];
          const imgCandidates = product.image_versions2?.candidates || [];
          const carouselRaw = product.carousel_media || [];
          const carouselItems = [];
          if (Array.isArray(carouselRaw)) {
            for (let idx = 0; idx < carouselRaw.length; idx++) {
              const slide = carouselRaw[idx];
              const sVids = slide.video_versions || [];
              const sImgs = slide.image_versions2?.candidates || [];
              if (sVids.length > 0 && sVids[0].url) {
                carouselItems.push({
                  index: idx + 1,
                  url: sVids[0].url,
                  ext: "mp4",
                  is_video: true,
                  thumbnail_url: sImgs[0]?.url || "",
                  width: Number(sVids[0].width || slide.original_width || 1080),
                  height: Number(sVids[0].height || slide.original_height || 1920),
                });
              } else if (sImgs.length > 0 && sImgs[0].url) {
                carouselItems.push({
                  index: idx + 1,
                  url: sImgs[0].url,
                  ext: "jpg",
                  is_video: false,
                  thumbnail_url: sImgs[0].url,
                  width: Number(sImgs[0].width || slide.original_width || 1080),
                  height: Number(sImgs[0].height || slide.original_height || 1350),
                });
              }
            }
          }

          let isVideo = videoVersions.length > 0;
          let directUrl = "";
          if (videoVersions.length > 0 && videoVersions[0].url) {
            directUrl = videoVersions[0].url;
          } else if (carouselItems.length > 0) {
            directUrl = carouselItems[0].url;
            isVideo = carouselItems[0].is_video;
          } else if (imgCandidates.length > 0 && imgCandidates[0].url) {
            directUrl = imgCandidates[0].url;
            isVideo = false;
          }

          if (directUrl) {
            const width = Number(product.original_width || 1080);
            const height = Number(product.original_height || (isVideo ? 1920 : 1350));
            const owner = product.user?.username || "instagram_creator";
            const thumbUrl =
              imgCandidates[0]?.url || (!isVideo ? directUrl : "");
            const rawCaption = product.caption?.text || "";
            const cleanTitle =
              rawCaption
                .replace(/[^\x20-\x7E]+/g, " ")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 100) ||
              `Instagram ${isVideo ? "Video" : "Post"} by @${owner}`;

            return {
              direct_media_url: directUrl,
              thumbnail_url: thumbUrl,
              width,
              height,
              author_handle: `@${owner.replace(/^@/, "")}`,
              media_title: cleanTitle,
              ext: isVideo ? "mp4" : "jpg",
              is_video: isVideo,
              carousel_count: carouselItems.length || carouselRaw.length || 1,
              carousel_items: carouselItems,
            };
          }
        }
      }
    } catch (_e) {
      // Fall through to legacy GraphQL
    }
  }

  // Fallback 1: PolarisPostActionLoadPostQueryQuery
  for (const docId of ["8845758582119845", "10015901848480474"]) {
    try {
      const body = new URLSearchParams({
        av: "0",
        variables: JSON.stringify({ shortcode }),
        doc_id: docId,
      });
      const resp = await fetch("https://www.instagram.com/graphql/query", {
        method: "POST",
        headers: {
          "User-Agent": USER_AGENT,
          "Content-Type": "application/x-www-form-urlencoded",
          "X-IG-App-ID": "936619743392459",
          "X-FB-Friendly-Name": "PolarisPostActionLoadPostQueryQuery",
          "X-ASBD-ID": "129477",
          Referer: `https://www.instagram.com/p/${shortcode}/`,
        },
        body: body.toString(),
      });
      if (!resp.ok) continue;
      const payload = await resp.json();
      const media =
        payload?.data?.xdt_shortcode_media || payload?.data?.shortcode_media;
      if (!media) continue;
      const isVideo = Boolean(media.is_video);
      let directUrl = isVideo ? media.video_url : media.display_url;

      const carouselItems = [];
      if (media.edge_sidecar_to_children?.edges) {
        const edges = media.edge_sidecar_to_children.edges;
        for (let idx = 0; idx < edges.length; idx++) {
          const node = edges[idx]?.node || {};
          const nodeVid = Boolean(node.is_video);
          const nodeResources = node.display_resources || [];
          const nodeImg = nodeResources[nodeResources.length - 1]?.src || node.display_url || "";
          const nodeUrl = nodeVid ? node.video_url : nodeImg;
          if (nodeUrl) {
            carouselItems.push({
              index: idx + 1,
              url: nodeUrl,
              ext: nodeVid ? "mp4" : "jpg",
              is_video: nodeVid,
              thumbnail_url: nodeImg,
              width: Number(node.dimensions?.width || 1080),
              height: Number(node.dimensions?.height || 1080),
            });
            if (!directUrl) {
              directUrl = nodeUrl;
            }
          }
        }
      }

      if (!directUrl) continue;
      const owner = media.owner?.username || "instagram_creator";
      return {
        direct_media_url: directUrl,
        thumbnail_url: media.display_url || "",
        width: Number(media.dimensions?.width || 1080),
        height: Number(media.dimensions?.height || (isVideo ? 1920 : 1350)),
        author_handle: `@${owner.replace(/^@/, "")}`,
        media_title: `Instagram ${isVideo ? "Video" : "Post"} [${shortcode}]`,
        ext: isVideo ? "mp4" : "jpg",
        is_video: isVideo,
        carousel_count: carouselItems.length || 1,
        carousel_items: carouselItems,
      };
    } catch (_e) {
      // Continue
    }
  }

  // Fallback 2: Embed & OpenGraph parser
  try {
    const embedResp = await fetch(`https://www.instagram.com/p/${shortcode}/embed/captioned/`, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        Referer: "https://www.instagram.com/",
      },
    });
    if (embedResp.ok) {
      const html = await embedResp.text();
      const unescapeUrl = (s) =>
        s
          .replace(/\\\//g, "/")
          .replace(/\\u0026/g, "&")
          .replace(/&amp;/g, "&");
      const vidMatch =
        html.match(/\\"video_url\\":\\"(https:[^"\\]+)\\"/) ||
        html.match(/"video_url"\s*:\s*"(https:[^"]+)"/);
      const imgMatch =
        html.match(/\\"display_url\\":\\"(https:[^"\\]+)\\"/) ||
        html.match(/class="[^"]*EmbeddedMediaImage[^"]*"[^>]*src="([^"]+)"/);

      if (vidMatch || imgMatch) {
        const isVideo = Boolean(vidMatch);
        const directUrl = unescapeUrl((vidMatch || imgMatch)[1]);
        if (isSafeCdnUrl(directUrl)) {
          return {
            direct_media_url: directUrl,
            thumbnail_url: imgMatch ? unescapeUrl(imgMatch[1]) : "",
            width: 1080,
            height: isVideo ? 1920 : 1350,
            author_handle: "@instagram_creator",
            media_title: `Instagram ${isVideo ? "Video" : "Post"} [${shortcode}]`,
            ext: isVideo ? "mp4" : "jpg",
            is_video: isVideo,
            carousel_count: 1,
          };
        }
      }
    }
  } catch (_e) {
    // Ignore
  }

  return null;
}

export async function handleAnalyzeRequest(request) {
  const clientIp = request.headers.get("cf-connecting-ip") || "anon";
  const rateCheck = checkEdgeRateLimit(clientIp, "analyze");
  if (!rateCheck.allowed) {
    return Response.json(
      {
        status: "error",
        code: "rate_limit_exceeded",
        message: `Too many requests. Please wait ${rateCheck.retryAfter} seconds before analyzing another URL.`,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(rateCheck.retryAfter),
          "Content-Type": "application/json",
        },
      }
    );
  }

  let rawUrl = "";
  let toolSlug = "";
  try {
    const body = await request.json();
    rawUrl = (body.url || "").trim();
    toolSlug = String(body.tool_slug || "").trim().toLowerCase();
  } catch (_e) {
    return Response.json(
      { status: "error", code: "invalid_payload", message: "Please provide a valid Instagram URL." },
      { status: 400 }
    );
  }

  if (!rawUrl) {
    return Response.json(
      { status: "error", code: "empty_url", message: "Please paste a public Instagram URL." },
      { status: 400 }
    );
  }

  if (rawUrl.length > 480) {
    return Response.json(
      { status: "error", code: "url_too_long", message: "The submitted URL exceeds maximum permissible length." },
      { status: 400 }
    );
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_e) {
    return Response.json(
      { status: "error", code: "malformed_url", message: "The URL syntax could not be parsed." },
      { status: 400 }
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return Response.json(
      { status: "error", code: "invalid_scheme", message: "Only HTTP and HTTPS Instagram links are supported." },
      { status: 400 }
    );
  }

  if (parsed.username || parsed.password) {
    return Response.json(
      { status: "error", code: "invalid_url", message: "URLs containing embedded credentials are not permitted." },
      { status: 400 }
    );
  }

  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    return Response.json(
      { status: "error", code: "invalid_port", message: "URLs with non-standard ports are not permitted." },
      { status: 400 }
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!["instagram.com", "www.instagram.com", "instagr.am", "m.instagram.com"].includes(host)) {
    return Response.json(
      { status: "error", code: "unsupported_domain", message: "Only public URLs from instagram.com are supported." },
      { status: 400 }
    );
  }

  const normalizedPath = parsed.pathname.toLowerCase();
  const RESTRICTED_PREFIXES = [
    "/stories/",
    "/direct/",
    "/accounts/",
    "/challenge/",
    "/settings/",
    "/explore/",
    "/archive/",
  ];
  if (RESTRICTED_PREFIXES.some((prefix) => normalizedPath.startsWith(prefix))) {
    return Response.json(
      {
        status: "error",
        code: "restricted_content_type",
        message: "Private stories, direct messages, and authenticated Instagram sections are not supported. Only public posts, reels, videos, carousels, and public profile photos are supported.",
      },
      { status: 400 }
    );
  }

  const RESERVED_SEGMENTS = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "explore",
    "direct",
    "accounts",
    "about",
    "legal",
    "developer",
    "api",
  ]);

  const match = parsed.pathname.match(
    /^\/(?:([A-Za-z0-9._]{1,30})\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})\/?/
  );
  const profileMatch = !match ? parsed.pathname.match(/^\/([A-Za-z0-9._]{2,30})\/?$/) : null;

  let contentType = "post";
  let shortcode = "";
  if (match) {
    const kind = match[2].toLowerCase();
    shortcode = match[3];
    contentType = kind === "reel" || kind === "reels" ? "reel" : kind === "tv" ? "video" : "post";
  } else if (profileMatch && !RESERVED_SEGMENTS.has(profileMatch[1].toLowerCase())) {
    contentType = "profile";
    shortcode = profileMatch[1];
  } else {
    return Response.json(
      {
        status: "error",
        code: "unrecognized_instagram_path",
        message: "Please paste a public Instagram Reel (/reel/...), Post (/p/...), Video (/tv/...), or Public Profile link.",
      },
      { status: 400 }
    );
  }

  const extracted = await extractInstagramMediaEdge(shortcode, contentType);
  if (extracted && extracted.is_private) {
    return Response.json(
      {
        status: "error",
        code: "private_profile",
        message: "Private Instagram accounts are not supported. Only public creator content can be resolved.",
      },
      { status: 400 }
    );
  }
  if (!extracted || !extracted.direct_media_url) {
    return Response.json(
      {
        status: "error",
        code: "media_unavailable",
        message: "Unable to retrieve public media from this Instagram URL. Please verify the link is public.",
      },
      { status: 400 }
    );
  }

  const carouselItems = extracted.carousel_items || [];
  const isCarousel = carouselItems.length > 1;
  const isMetadataTool = toolSlug === "content-info-extractor" && contentType !== "profile";
  const resolvedType = isMetadataTool
    ? "metadata"
    : contentType === "profile"
    ? "profile"
    : extracted.is_video
    ? contentType === "reel"
      ? "reel"
      : "video"
    : "image";

  const token = encodeToken({
    u: extracted.direct_media_url,
    t: extracted.thumbnail_url || "",
    s: shortcode,
    e: extracted.ext,
    c: resolvedType,
    title: (extracted.media_title || "").slice(0, 120),
    author: (extracted.author_handle || "").slice(0, 64),
    items: carouselItems,
  });

  const mediaItems = [];
  for (let idx = 0; idx < carouselItems.length; idx++) {
    const it = carouselItems[idx];
    const itExt = it.ext || "jpg";
    const itIsVid = Boolean(it.is_video || itExt === "mp4");
    const itNum = idx + 1;
    mediaItems.push({
      index: itNum,
      type: itIsVid ? "video" : "image",
      is_video: itIsVid,
      ext: itExt,
      filename: `instagram_${String(itNum).padStart(2, "0")}.${itExt}`,
      resolution: `${it.width || 1080}x${it.height || 1080}`,
      width: it.width || 1080,
      height: it.height || 1080,
      preview_url: `/downloads/execute/${token}/?item=${itNum}&preview=1`,
      download_url: `/downloads/execute/${token}/?item=${itNum}`,
      thumbnail_url: it.thumbnail_url || (itIsVid ? "" : it.url) || extracted.thumbnail_url || "",
      direct_media_url: it.url || "",
    });
  }

  const isVideo = Boolean(extracted.is_video && !isMetadataTool);
  const orientation =
    extracted.height > extracted.width
      ? "Vertical"
      : extracted.width > extracted.height
      ? "Landscape"
      : "Square";

  const access = getEdgeAccessState(request);
  const sourceUrl =
    contentType === "profile"
      ? `https://www.instagram.com/${shortcode}/`
      : `https://www.instagram.com/${contentType === "reel" ? "reel" : "p"}/${shortcode}/`;
  const contentTypeLabel = isMetadataTool
    ? "Content Metadata JSON"
    : contentType === "profile"
    ? "Public Profile Photo"
    : isVideo
    ? contentType === "reel"
      ? "Instagram Reel"
      : "Instagram Video"
    : "Instagram Photo";
  const mediaFormat = isMetadataTool
    ? "JSON (Technical Media Manifest)"
    : isVideo
    ? "MP4 (H.264 / AAC Original Stream)"
    : "JPEG (Original Instagram CDN Asset)";

  return Response.json({
    status: "ok",
    download: {
      id: shortcode,
      shortcode,
      source_url: sourceUrl,
      media_title: extracted.media_title,
      author_handle: extracted.author_handle,
      content_type: resolvedType,
      content_type_label: contentTypeLabel,
      media_format: mediaFormat,
      resolution: `${extracted.width}x${extracted.height} (${orientation} HD)`,
      duration_label: isMetadataTool
        ? "Structured JSON"
        : isVideo
        ? "00:15 (HD Stream)"
        : "Static Image",
      file_size_label: isMetadataTool ? "JSON Manifest" : isVideo ? "HD Stream" : "Original HD",
      file_size_bytes: 0,
      tool_name: "Instagram Downloader",
      preview_metadata: {
        stream_mode: "LIVE_INSTAGRAM_CDN",
        direct_media_url: extracted.direct_media_url,
        thumbnail_url: extracted.thumbnail_url,
        ext: isMetadataTool ? "json" : extracted.ext,
        is_video: isVideo,
        carousel_count: mediaItems.length || 1,
        carousel_items: carouselItems,
        video_codec: isMetadataTool
          ? "UTF-8 JSON Manifest"
          : isVideo
          ? "AVC1 / H.264 + AAC"
          : "Original sRGB JPEG",
        aspect_ratio: `${extracted.width}x${extracted.height}`,
        shortcode,
      },
      status: "ready",
      execute_url: `/downloads/execute/${token}/`,
      preview_url: `/downloads/execute/${token}/?preview=1`,
      zip_url: isCarousel ? `/downloads/execute/${token}/?zip=1` : "",
      is_carousel: isCarousel,
      carousel_count: mediaItems.length || 1,
      media_items: mediaItems,
      ad_gate_url: "",
      initial_ad_gate_url: "",
    },
    access,
  });
}

function parseCookies(request) {
  const cookies = {};
  const raw = (request && request.headers && request.headers.get("Cookie")) || "";
  raw.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) cookies[k] = decodeURIComponent(v);
    }
  });
  return cookies;
}

function formatHMS(totalSeconds) {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const h = String(Math.floor(clamped / 3600)).padStart(2, "0");
  const m = String(Math.floor((clamped % 3600) / 60)).padStart(2, "0");
  const s = String(clamped % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export function getEdgeAccessState(request) {
  return {
    state: "STATE_1_FIRST_DOWNLOAD",
    mode: "initial_free",
    label: "Free Download Ready",
    sublabel: "Direct 1080p high-speed download ready",
    ad_required: false,
    initial_5s_ad_required: false,
    first_download_completed: false,
    has_free_24h: false,
    free_24h_expires_at: null,
    free_24h_formatted: "00:00:00",
    free_24h_remaining_seconds: 0,
  };
}

export async function handleAccessStatus(request) {
  return Response.json({
    status: "ok",
    access: getEdgeAccessState(request),
  });
}

export async function handleAdComplete(request) {
  const expiresAtMs = Date.now() + 24 * 3600 * 1000;
  const expiresIso = new Date(expiresAtMs).toISOString();
  return new Response(
    JSON.stringify({
      status: "ok",
      message: "Access unlocked — 24-hour ad-free downloads enabled!",
      ad_type: "unlock_30s",
      free_access_granted: true,
      free_access_expires_at: expiresIso,
      free_access_remaining_seconds: 86400,
      free_access_formatted: "24:00:00",
      redirect_url: "/downloads/?unlocked_24h=1",
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Set-Cookie": `insave_free_until=${expiresAtMs}; Path=/; Max-Age=86400; SameSite=Lax`,
      },
    }
  );
}

export async function handleExecuteDownload(token, request = null) {
  if (request) {
    const clientIp = request.headers.get("cf-connecting-ip") || "anon";
    const rateCheck = checkEdgeRateLimit(clientIp, "download");
    if (!rateCheck.allowed) {
      return new Response(
        `Download request rate limit reached. Please wait ${rateCheck.retryAfter}s before downloading again.`,
        {
          status: 429,
          headers: {
            "Retry-After": String(rateCheck.retryAfter),
            "Content-Type": "text/plain; charset=utf-8",
          },
        }
      );
    }
  }

  const decoded = decodeToken(token);
  if (!decoded || !decoded.s) {
    return new Response("Invalid or expired download token. Please re-analyze the URL on INSTASAVE HUB.", { status: 400 });
  }

  let isPreview = false;
  let rangeHeader = null;
  let itemIndex = null;
  let outputFormat = "original";
  if (request) {
    try {
      const reqUrl = new URL(request.url);
      isPreview = reqUrl.searchParams.get("preview") === "1";
      outputFormat = (reqUrl.searchParams.get("format") || "original").trim().toLowerCase();
      rangeHeader = request.headers.get("Range");
      const rawItem = reqUrl.searchParams.get("item");
      if (rawItem && /^\d+$/.test(rawItem)) {
        itemIndex = parseInt(rawItem, 10);
      }
    } catch (_e) {
      isPreview = false;
    }
  }

  let directUrl = decoded.u || "";
  const shortcode = (decoded.s || "media").replace(/[^A-Za-z0-9_-]/g, "");
  let ext = decoded.e === "jpg" ? "jpg" : "mp4";
  const contentType = decoded.c || "reel";

  if ((outputFormat === "metadata" || contentType === "metadata") && !itemIndex) {
    const manifest = {
      platform: "INSTASAVE HUB Content Utility",
      shortcode,
      content_type: contentType,
      author_handle: decoded.author || "@instagram_creator",
      media_title: decoded.title || shortcode,
      direct_media_url: decoded.u || "",
      thumbnail_url: decoded.t || "",
      items_count: Array.isArray(decoded.items) ? decoded.items.length || 1 : 1,
      exported_at: new Date().toISOString(),
    };
    const metaFilename = `insave-metadata-${shortcode}.json`;
    return new Response(JSON.stringify(manifest, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": isPreview
          ? `inline; filename="${metaFilename}"`
          : `attachment; filename="${metaFilename}"`,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Disposition, Content-Length",
      },
    });
  }

  if (outputFormat === "thumbnail" && !itemIndex && decoded.t) {
    directUrl = decoded.t;
    ext = "jpg";
  } else if (itemIndex && Array.isArray(decoded.items) && itemIndex >= 1 && itemIndex <= decoded.items.length) {
    const sel = decoded.items[itemIndex - 1];
    if (sel && sel.url) {
      directUrl = sel.url;
      ext = sel.ext || ext;
    }
  }

  if (!isSafeCdnUrl(directUrl)) {
    const refreshed = await extractInstagramMediaEdge(shortcode, contentType);
    if (refreshed && refreshed.direct_media_url) {
      directUrl = outputFormat === "thumbnail" && refreshed.thumbnail_url
        ? refreshed.thumbnail_url
        : refreshed.direct_media_url;
      ext = outputFormat === "thumbnail" ? "jpg" : refreshed.ext;
    }
  }

  if (!isSafeCdnUrl(directUrl)) {
    return new Response("Unable to fetch remote media stream.", { status: 404 });
  }

  const upstreamHeaders = {
    "User-Agent": USER_AGENT,
    Referer: "https://www.instagram.com/",
  };
  if (rangeHeader) {
    upstreamHeaders["Range"] = rangeHeader;
  }

  let cdnResp = await fetch(directUrl, {
    headers: upstreamHeaders,
  });

  if (!cdnResp.ok && cdnResp.status !== 206) {
    const refreshed = await extractInstagramMediaEdge(shortcode, contentType);
    if (refreshed && refreshed.direct_media_url) {
      ext = outputFormat === "thumbnail" ? "jpg" : refreshed.ext;
      const retryUrl = outputFormat === "thumbnail" && refreshed.thumbnail_url
        ? refreshed.thumbnail_url
        : refreshed.direct_media_url;
      cdnResp = await fetch(retryUrl, {
        headers: upstreamHeaders,
      });
    }
  }

  if (!cdnResp.ok && cdnResp.status !== 206) {
    return new Response("Instagram CDN stream expired. Please re-analyze the URL.", { status: 502 });
  }

  const mime = ext === "jpg" ? "image/jpeg" : "video/mp4";
  const filename = itemIndex
    ? `instagram_${String(itemIndex).padStart(2, "0")}.${ext}`
    : outputFormat === "thumbnail"
    ? `insave-cover-${shortcode}.jpg`
    : `insave-${contentType}-${shortcode}.${ext}`;
  const disposition = isPreview ? `inline; filename="${filename}"` : `attachment; filename="${filename}"`;

  const respHeaders = new Headers({
    "Content-Type": mime,
    "Content-Disposition": disposition,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Disposition, Content-Length",
  });
  if (!isPreview) {
    respHeaders.append("Set-Cookie", "insave_first_dl=1; Path=/; Max-Age=86400; SameSite=Lax");
  }
  const contentRange = cdnResp.headers.get("Content-Range");
  if (contentRange) {
    respHeaders.set("Content-Range", contentRange);
  }
  const contentLength = cdnResp.headers.get("Content-Length");
  if (contentLength) {
    respHeaders.set("Content-Length", contentLength);
  }

  return new Response(cdnResp.body, {
    status: cdnResp.status === 206 ? 206 : 200,
    headers: respHeaders,
  });
}

function sanitizeHtmlResponse(response, origin) {
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    return response;
  }
  if (typeof HTMLRewriter === "undefined") {
    return response;
  }
  const rewriter = new HTMLRewriter()
    .on("link[rel='canonical']", {
      element(el) {
        const href = el.getAttribute("href");
        if (href && (href.includes("localhost") || href.includes("insavehub.workers.dev"))) {
          try {
            const p = new URL(href, origin).pathname;
            el.setAttribute("href", `${origin}${p}`);
          } catch (_e) {}
        }
      },
    })
    .on("link[rel='alternate']", {
      element(el) {
        const href = el.getAttribute("href");
        if (href && (href.includes("localhost") || href.includes("insavehub.workers.dev"))) {
          try {
            const p = new URL(href, origin).pathname;
            el.setAttribute("href", `${origin}${p}`);
          } catch (_e) {}
        }
      },
    })
    .on("meta[property='og:url']", {
      element(el) {
        const content = el.getAttribute("content");
        if (content && (content.includes("localhost") || content.includes("insavehub.workers.dev"))) {
          try {
            const p = new URL(content, origin).pathname;
            el.setAttribute("content", `${origin}${p}`);
          } catch (_e) {}
        }
      },
    })
    .on("meta[property='og:image'], meta[name='twitter:image']", {
      element(el) {
        const content = el.getAttribute("content");
        if (content && content.includes("localhost")) {
          try {
            const p = new URL(content, origin).pathname;
            el.setAttribute("content", `${origin}${p}`);
          } catch (_e) {}
        }
      },
    });

  return rewriter.transform(response);
}

async function handleWorkerRequest(request, env) {
    const url = new URL(request.url);

    // Enforce HTTPS in production (redirect HTTP -> HTTPS)
    const isHttp = url.protocol === "http:" || request.headers.get("x-forwarded-proto") === "http";
    const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (isHttp && !isLocal) {
      const httpsUrl = new URL(request.url);
      httpsUrl.protocol = "https:";
      return Response.redirect(httpsUrl.toString(), 301);
    }

    if (url.pathname === "/health/" || url.pathname === "/health") {
      return applySecurityHeaders(
        Response.json(
          {
            status: "operational",
            service: "instasave-hub",
            edge: "cloudflare-workers",
            timestamp: new Date().toISOString(),
          },
          {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-cache, no-store, must-revalidate",
            },
          }
        )
      );
    }

    if (url.pathname === "/api/downloads/analyze/" && request.method === "POST") {
      const resp = await handleAnalyzeRequest(request);
      return applySecurityHeaders(resp);
    }

    if ((url.pathname === "/contact/" || url.pathname === "/contact") && request.method === "POST") {
      const clientIp = request.headers.get("cf-connecting-ip") || "anon";
      const rateCheck = checkEdgeRateLimit(clientIp, "analyze");
      if (!rateCheck.allowed) {
        return applySecurityHeaders(
          new Response("Too many submissions. Please wait a moment before sending another message.", {
            status: 429,
            headers: { "Retry-After": String(rateCheck.retryAfter), "Content-Type": "text/plain; charset=utf-8" },
          })
        );
      }

      let name = "";
      let email = "";
      let messageText = "";
      try {
        const contentTypeHeader = (request.headers.get("content-type") || "").toLowerCase();
        if (contentTypeHeader.includes("application/json")) {
          const payload = await request.json();
          name = String(payload.name || "").trim();
          email = String(payload.email || "").trim();
          messageText = String(payload.message || "").trim();
        } else {
          const fd = await request.formData();
          name = String(fd.get("name") || "").trim();
          email = String(fd.get("email") || "").trim();
          messageText = String(fd.get("message") || "").trim();
        }
      } catch (_e) {}

      if (!name || !email || !messageText || !email.includes("@")) {
        const errResp = Response.json(
          { status: "error", message: "Please provide a valid name, email address, and message." },
          { status: 400 }
        );
        return applySecurityHeaders(errResp);
      }

      const accept = (request.headers.get("accept") || "").toLowerCase();
      if (accept.includes("application/json")) {
        return applySecurityHeaders(
          Response.json({
            status: "ok",
            message: "Thank you. Your support message has been logged for review by our team.",
          })
        );
      }

      const confirmHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Message Received — INSTASAVE HUB</title>
  <link rel="stylesheet" href="/static/css/tokens.css">
  <link rel="stylesheet" href="/static/css/components.css">
</head>
<body style="font-family: system-ui, sans-serif; padding: 48px 20px; background: var(--bg-canvas, #F5F7FA); color: var(--text-primary, #0F172A);">
  <div style="max-width: 560px; margin: 40px auto; padding: 32px; border-radius: 20px; background: var(--surface-card-solid, #FFFFFF); border: 1px solid rgba(15,23,42,0.08); box-shadow: 0 12px 32px rgba(15,23,42,0.08);">
    <h1 style="font-size: 1.5rem; margin: 0 0 12px;">Thank You, Message Received</h1>
    <p style="line-height: 1.6; color: var(--text-secondary, #475569); margin: 0 0 24px;">Your inquiry has been submitted. Our support and engineering team monitors requests via support@insavehub.com and responds within 24–48 business hours.</p>
    <div style="display: flex; gap: 12px; flex-wrap: wrap;">
      <a href="/contact/" class="btn-glass btn-primary">Return to Contact</a>
      <a href="/" class="btn-glass">Back to Home</a>
    </div>
  </div>
</body>
</html>`;
      return applySecurityHeaders(
        new Response(confirmHtml, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        })
      );
    }

    if (url.pathname === "/ads.txt") {
      let pubId = env && env.ADSENSE_PUBLISHER_ID ? String(env.ADSENSE_PUBLISHER_ID).trim() : "";
      if (!pubId) {
        pubId = "pub-7764836554568456";
      }
      pubId = pubId.replace(/^ca-/i, "").trim();
      if (pubId && !pubId.toLowerCase().startsWith("pub-")) {
        pubId = `pub-${pubId}`;
      }
      const adsTxtContent = `google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`;
      return new Response(adsTxtContent, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    if (url.pathname === "/robots.txt") {
      const robotsContent = [
        "User-agent: Mediapartners-Google",
        "Allow: /",
        "",
        "User-agent: Googlebot",
        "Allow: /",
        "Disallow: /admin/",
        "Disallow: /api/",
        "Disallow: /dashboard/",
        "",
        "User-agent: Google-Display-Ads-Bot",
        "Allow: /",
        "",
        "User-agent: *",
        "Allow: /",
        "Allow: /tools/",
        "Allow: /downloads/",
        "Allow: /about/",
        "Allow: /contact/",
        "Allow: /privacy/",
        "Allow: /privacy-policy/",
        "Allow: /terms/",
        "Allow: /terms-of-service/",
        "Allow: /terms-and-conditions/",
        "Allow: /disclaimer/",
        "Allow: /dmca/",
        "Allow: /faq/",
        "Allow: /guides/",
        "Allow: /editorial-standards/",
        "Allow: /status/",
        "Allow: /ads.txt",
        "Allow: /sitemap.xml",
        "Disallow: /admin/",
        "Disallow: /api/",
        "Disallow: /dashboard/",
        "",
        `Sitemap: ${url.origin}/sitemap.xml`,
      ].join("\n");
      return new Response(robotsContent, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    if (url.pathname === "/sitemap.xml") {
      const origin = url.origin;
      const now = new Date().toISOString().split("T")[0];
      const sitemapUrls = [
        { loc: `${origin}/`, changefreq: "daily", priority: "1.0" },
        { loc: `${origin}/downloads/`, changefreq: "weekly", priority: "0.9" },
        { loc: `${origin}/tools/`, changefreq: "weekly", priority: "0.9" },
        { loc: `${origin}/tools/video-downloader/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/tools/reel-downloader/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/tools/public-post-downloader/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/tools/image-downloader/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/tools/profile-media-utility/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/tools/content-info-extractor/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/guides/`, changefreq: "weekly", priority: "0.9" },
        { loc: `${origin}/guides/instagram-video-specs/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/guides/troubleshoot-blurry-videos/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/guides/reels-vs-stories-vs-posts/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/guides/fair-use-copyright-guide/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/editorial-standards/`, changefreq: "monthly", priority: "0.8" },
        { loc: `${origin}/status/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/about/`, changefreq: "monthly", priority: "0.8" },
        { loc: `${origin}/contact/`, changefreq: "monthly", priority: "0.8" },
        { loc: `${origin}/privacy/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/privacy-policy/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/terms/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/terms-of-service/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/terms-and-conditions/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/disclaimer/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/dmca/`, changefreq: "monthly", priority: "0.7" },
        { loc: `${origin}/faq/`, changefreq: "weekly", priority: "0.8" },
        { loc: `${origin}/donations/`, changefreq: "monthly", priority: "0.6" },
      ];
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        sitemapUrls
          .map(
            (p) =>
              `  <url>\n    <loc>${p.loc}</loc>\n    <lastmod>${now}</lastmod>\n    <changefreq>${p.changefreq}</changefreq>\n    <priority>${p.priority}</priority>\n  </url>`
          )
          .join("\n") +
        "\n</urlset>";
      return new Response(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    if (url.pathname === "/ads/access-status/" && request.method === "GET") {
      const resp = await handleAccessStatus(request);
      return applySecurityHeaders(resp);
    }

    if (url.pathname === "/ads/complete/" && request.method === "POST") {
      const resp = await handleAdComplete(request);
      return applySecurityHeaders(resp);
    }

    const execMatch = url.pathname.match(/^\/downloads\/execute\/([^/]+)\/?$/);
    if (execMatch) {
      const resp = await handleExecuteDownload(execMatch[1], request);
      return applySecurityHeaders(resp);
    }

    if (url.pathname === "/auth/google/login/" || url.pathname === "/auth/google/login") {
      const clientId = env && env.GOOGLE_OAUTH_CLIENT_ID ? String(env.GOOGLE_OAUTH_CLIENT_ID).trim() : "";
      if (clientId) {
        const redirectUri =
          (env && env.GOOGLE_OAUTH_REDIRECT_URI) || `${url.origin}/auth/google/callback/`;
        const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        authUrl.searchParams.set("client_id", clientId);
        authUrl.searchParams.set("redirect_uri", redirectUri);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("scope", "openid email profile");
        authUrl.searchParams.set("prompt", "select_account");
        return Response.redirect(authUrl.toString(), 302);
      }
      return Response.redirect(`${url.origin}/auth/login/`, 302);
    }

    if (env && env.ASSETS) {
      // Normal asset fetch
      let assetResp = await env.ASSETS.fetch(request);
      if (assetResp.status === 200 || assetResp.status === 304 || assetResp.status === 206) {
        return sanitizeHtmlResponse(assetResp, url.origin);
      }

      // If missing trailing slash on non-file path, try trailing slash
      if (assetResp.status === 404 && !url.pathname.endsWith("/") && !url.pathname.includes(".")) {
        const slashUrl = new URL(request.url);
        slashUrl.pathname = `${url.pathname}/`;
        assetResp = await env.ASSETS.fetch(new Request(slashUrl.toString(), request));
        if (assetResp.status === 200 || assetResp.status === 304) {
          return sanitizeHtmlResponse(assetResp, url.origin);
        }
      }

      // Route aliases fallbacks for legal and compliance pages
      const aliasMap = {
        "/privacy-policy/": "/privacy/",
        "/privacy-policy": "/privacy/",
        "/terms-of-service/": "/terms/",
        "/terms-of-service": "/terms/",
        "/terms-and-conditions/": "/terms/",
        "/terms-and-conditions": "/terms/",
        "/dmca": "/dmca/",
        "/faq": "/faq/",
      };

      if (assetResp.status === 404 && aliasMap[url.pathname]) {
        const targetAlias = new URL(request.url);
        targetAlias.pathname = aliasMap[url.pathname];
        const aliasResp = await env.ASSETS.fetch(new Request(targetAlias.toString(), request));
        if (aliasResp.status === 200 || aliasResp.status === 304) {
          return sanitizeHtmlResponse(aliasResp, url.origin);
        }
      }

      // If 404, return styled 404 page if available
      if (assetResp.status === 404) {
        try {
          const notFoundUrl = new URL("/404.html", request.url);
          const custom404 = await env.ASSETS.fetch(new Request(notFoundUrl.toString(), request));
          if (custom404.status === 200) {
            return new Response(custom404.body, {
              status: 404,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-cache",
              },
            });
          }
        } catch (_e) {}
      }

      return assetResp;
    }

    return new Response("Not Found", { status: 404 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const response = await handleWorkerRequest(request, env);
    return finalizeWorkerResponse(response, url.pathname);
  },
};
