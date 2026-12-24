/**
 * DooFlix 4KHDHub - Nuvio Provider (TV)
 *
 * Based on the official DooFlix 11.1 plugin manifest + providers/4khdhub.js:
 *   - Search 4KHDHub by TMDB title
 *   - Parse target season/episode download blocks
 *   - Decode GreenMotors tokens, resolve HubCloud/HubDrive to direct streams
 *   - Mirror successful results to links.watchkar.com (WatchKar cache API) so the
 *     DooFlix Ultra (Main) provider can serve them instantly on next request
 *
 * Unlike the original plugin (which returned [] and only synced to cache), this
 * provider also returns the resolved direct streams inside Nuvio.
 * No ads, no donation popups, no telemetry.
 */

var TMDB_API_KEY = 'd80ba92bc7cefe3359668d30d06f3305';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
var BASE_URL = 'https://4khdhub.one';
var CACHE_API_URL = 'https://links.watchkar.com/save_4khdhub_cache.php';
var USER_AGENT = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function log(msg) {
    try { console.log('[DooFlix-4KHDHub] ' + msg); } catch (_) {}
}

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
        .replace(/&#x2F;/gi, '/').replace(/&#47;/g, '/').replace(/\\\//g, '/');
}

function cleanUrl(u) {
    return String(u || '').trim()
        .replace(/\\\//g, '/').replace(/ /g, '%20').replace(/\[/g, '%5B').replace(/\]/g, '%5D')
        .replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/\{/g, '%7B')
        .replace(/\}/g, '%7D').replace(/\|/g, '%7C').replace(/\^/g, '%5E').replace(/`/g, '%60');
}

function normalizeQuality(q) {
    var s = String(q || '').toLowerCase();
    if (/2160|4k|uhd/.test(s)) return '2160p';
    if (/1440/.test(s)) return '1440p';
    if (/1080|fhd/.test(s)) return '1080p';
    if (/720|hd/.test(s)) return '720p';
    if (/480|sd/.test(s)) return '480p';
    if (/360/.test(s)) return '360p';
    return '';
}

function detectQuality(text) {
    var m = String(text || '').match(/\b(2160p|4k|1440p|1080p|720p|480p|360p)\b/i);
    return m ? normalizeQuality(m[1]) : '';
}

function qualityRank(q) {
    var n = normalizeQuality(q);
    return { '2160p': 6, '1440p': 5, '1080p': 4, '720p': 3, '480p': 2, '360p': 1 }[n] || 0;
}

function decodeURIComponentSafe(s) {
    try { return decodeURIComponent(String(s || '')); } catch (_) { return String(s || ''); }
}

function parseAttributes(tagStr) {
    var attrs = {};
    if (!tagStr) return attrs;
    var attrRegex = /([a-zA-Z0-9\-_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    var match;
    while ((match = attrRegex.exec(tagStr)) !== null) {
        var key = match[1].toLowerCase();
        var val = match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : (match[4] !== undefined ? match[4] : ''));
        attrs[key] = decodeHtmlEntities(val);
    }
    return attrs;
}

function resolveUrl(baseUrl, relUrl) {
    try { return new URL(relUrl, baseUrl).href; } catch (_) { return relUrl; }
}

function extractAnchors(html, baseUrl) {
    var anchors = [];
    if (!html) return anchors;
    var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(html)) !== null) {
        var attrs = parseAttributes(m[1]);
        var href = attrs.href || '';
        if (!href || href.indexOf('javascript:') === 0 || href.indexOf('#') === 0) continue;
        anchors.push({
            href: resolveUrl(baseUrl, href),
            text: decodeHtmlEntities(String(m[2] || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()),
            ariaLabel: attrs['aria-label'] || '',
            className: attrs.class || ''
        });
    }
    return anchors;
}

function base64Decode(str) {
    if (!str) return '';
    var input = String(str).trim();
    if (typeof atob === 'function') {
        try { return decodeURIComponent(escape(atob(input))); } catch (_) {
            try { return atob(input); } catch (_) {}
        }
    }
    if (typeof Buffer !== 'undefined') {
        try { return Buffer.from(input, 'base64').toString('utf8'); } catch (_) {}
    }
    var b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    var decoded = '', cleanStr = input.replace(/[^A-Za-z0-9+/=]/g, ''), i = 0;
    while (i < cleanStr.length) {
        var e1 = b64.indexOf(cleanStr.charAt(i++)), e2 = b64.indexOf(cleanStr.charAt(i++));
        var e3 = b64.indexOf(cleanStr.charAt(i++)), e4 = b64.indexOf(cleanStr.charAt(i++));
        var c1 = (e1 << 2) | (e2 >> 4), c2 = ((e2 & 15) << 4) | (e3 >> 2), c3 = ((e3 & 3) << 6) | e4;
        decoded += String.fromCharCode(c1);
        if (e3 !== 64 && e3 !== -1) decoded += String.fromCharCode(c2);
        if (e4 !== 64 && e4 !== -1) decoded += String.fromCharCode(c3);
    }
    return decoded;
}

function rot13(str) {
    return String(str || '').replace(/[a-zA-Z]/g, function(c) {
        var code = c.charCodeAt(0);
        var base = code >= 65 && code <= 90 ? 65 : 97;
        return String.fromCharCode(((code - base + 13) % 26) + base);
    });
}

function decodeGreenMotorsToken(token) {
    try {
        var b1 = base64Decode(token);
        var b2 = base64Decode(b1);
        var r1 = rot13(b2);
        var b3 = base64Decode(r1);
        var jsonObj = JSON.parse(b3);
        if (jsonObj && jsonObj.o) return base64Decode(jsonObj.o).trim();
    } catch (e) {
        log('Token decode error: ' + e.message);
    }
    return null;
}

function safeFetch(url, options, timeoutMs) {
    var timer;
    options = options || {};
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs || 8000); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function httpText(url, headers, timeoutMs) {
    try {
        var res = await safeFetch(url, { headers: headers || {}, redirect: 'follow' }, timeoutMs || 8000);
        if (!res) return null;
        var text = '';
        try { text = await res.text(); } catch (_) {}
        return { status: res.status, url: res.url || url, text: text || '' };
    } catch (_) { return null; }
}

async function httpJson(url, headers, timeoutMs) {
    var r = await httpText(url, headers, timeoutMs);
    if (!r || !r.text) return null;
    try { return JSON.parse(r.text); } catch (_) { return null; }
}

async function probeVideo(url, timeoutMs) {
    var headers = {
        'User-Agent': USER_AGENT, 'Accept': '*/*', 'Range': 'bytes=0-1023', 'Referer': 'https://hubcloud.mov/'
    };
    try {
        var res = await safeFetch(url, { headers: headers, redirect: 'follow' }, timeoutMs || 8000);
        if (!res) return null;
        var st = res.status;
        var ct = (res.headers.get('content-type') || '').toLowerCase();
        var cd = (res.headers.get('content-disposition') || '').toLowerCase();
        var finalUrl = res.url || url;
        try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
        var good = /^(video\/|audio\/|application\/vnd\.apple\.mpegurl|application\/x-mpegurl)/.test(ct) ||
            ct.indexOf('octet-stream') >= 0 || ct.indexOf('matroska') >= 0 || ct.indexOf('mp4') >= 0 ||
            ct.indexOf('mpegurl') >= 0 || /filename=["']?[^"';]+\.(mkv|mp4|m3u8|webm|avi|mov)/i.test(cd);
        if ((st === 200 || st === 206) && good) return { url: finalUrl };
    } catch (_) {}
    return null;
}

function parseAnchors(html) {
    var out = [], re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(String(html || ''))) !== null) {
        out.push({ href: decodeHtmlEntities(m[1]), text: decodeHtmlEntities(String(m[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) });
    }
    return out;
}

/**
 * Resolve HubCloud/HubDrive pages to direct playable URLs.
 * Mirrors DooFlix's drivehub_deep_java + hd2_download_java resolvers.
 */
async function resolveHubDirect(url, quality, size, depth) {
    depth = depth || 0;
    if (depth > 2 || !url) return [];
    url = cleanUrl(decodeHtmlEntities(url));
    var out = [];

    if (/pixeldrain\.(com|dev)\/u\/([A-Za-z0-9]+)/i.test(url)) {
        var pid = (url.match(/\/u\/([A-Za-z0-9]+)/i) || [])[1];
        if (pid) out.push({
            url: 'https://pixeldrain.com/api/file/' + pid + '?download', label: 'PixelDrain', quality: quality || '', size: size || '',
            verified: false, headers: { 'User-Agent': USER_AGENT, 'Referer': 'https://pixeldrain.com/' }
        });
        return out;
    }
    if (/gofile\.io\/d\/([A-Za-z0-9]+)/i.test(url)) {
        var gid = (url.match(/\/d\/([A-Za-z0-9]+)/i) || [])[1];
        var gj = await httpJson('https://api.gofile.io/contents/' + gid + '?wt=4fd6sg89d7s6', { 'User-Agent': USER_AGENT }, 8000);
        var children = gj && gj.data && gj.data.children ? gj.data.children : null;
        if (children) {
            var keys = Object.keys(children);
            for (var gi = 0; gi < keys.length; gi++) {
                var node = children[keys[gi]];
                if (node && node.link) {
                    var gp = await probeVideo(cleanUrl(node.link), 9000);
                    if (gp) out.push({ url: cleanUrl(gp.url), label: 'GoFile', quality: quality || '', size: size || '', verified: true, headers: { 'User-Agent': USER_AGENT } });
                }
            }
        }
        return out;
    }
    if (/workers\.dev|r2\.dev|r2\.cloudflarestorage\.com|googleusercontent\.com|googleapis\.com|\.(mkv|mp4|m3u8)(\?|$)/i.test(url) && !/hubcloud\.[a-z]+\/drive/i.test(url)) {
        var p0 = await probeVideo(url, 9000);
        if (p0) out.push({
            url: cleanUrl(p0.url), label: 'HubCloud', quality: quality || detectQuality(decodeURIComponentSafe(p0.url)) || '',
            size: size || '', verified: true, headers: { 'User-Agent': USER_AGENT, 'Referer': 'https://hubcloud.mov/' }
        });
        return out;
    }

    var page = await httpText(url, { 'User-Agent': USER_AGENT, 'Referer': 'https://hubcloud.cx/', 'Accept': 'text/html,*/*' }, 10000);
    if (!page || !page.text) return out;
    var body = page.text;

    // HubDrive page links to HubCloud drive
    var hc = body.match(/https?:\/\/hubcloud\.[a-z]+\/drive\/[A-Za-z0-9_-]+/i);
    if (hc && hc[0].replace(/\/+$/, '') !== url.replace(/\/+$/, '')) {
        var nested = await resolveHubDirect(hc[0], quality, size, depth + 1);
        if (nested.length) return nested;
    }

    var gx = [], m, re = /https?:\/\/gamerxyt\.com\/hubcloud\.php\?[^"'\s<>\\]+/gi;
    while ((m = re.exec(body)) !== null) gx.push(cleanUrl(decodeHtmlEntities(m[0])));
    if (!gx.length) {
        var inner = (body.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i) || [])[1];
        if (inner && /gamerxyt\.com\/hubcloud\.php/i.test(inner)) gx.push(cleanUrl(decodeHtmlEntities(inner)));
    }

    var pages = [body];
    for (var g = 0; g < gx.length && g < 2; g++) {
        var gpage = await httpText(gx[g], { 'User-Agent': USER_AGENT, 'Referer': url, 'Accept': 'text/html,*/*' }, 10000);
        if (gpage && gpage.text) pages.push(gpage.text);
    }

    var tasks = [];
    for (var pi = 0; pi < pages.length; pi++) {
        var anchors = parseAnchors(pages[pi]);
        for (var ai = 0; ai < anchors.length && ai < 16; ai++) {
            var href = anchors[ai].href, txt = anchors[ai].text || '';
            if (!/^https?:\/\//i.test(href)) continue;
            if (/hubcloudreport|telegram|tutorial|how to|vpn|google\.com\/search/i.test(txt) && !/download/i.test(txt)) continue;
            if (/t\.me\/|gamerxyt\.com\/hubcloud\.php|hubcloud\.[a-z]+\/drive\/zd|hubcloud\.[a-z]+\/tg|tinyurl|winexch/i.test(href)) continue;
            var q = quality || detectQuality(txt) || detectQuality(href);
            var sz = size || ((txt.match(/([0-9.]+\s*(?:GB|MB))/i) || [])[1] || '').replace(/\s+/g, '');
            var label = /pixeldrain/i.test(href + txt) ? 'PixelDrain' : (/10gbps/i.test(txt) ? 'HubCloud 10Gbps' : (/fast|instant/i.test(txt) ? 'FastDL' : 'HubCloud'));
            tasks.push((async function(h, l, qq, ss) {
                h = cleanUrl(decodeHtmlEntities(h));
                if (/pixeldrain\.|gofile\.io/i.test(h)) {
                    var sub = await resolveHubDirect(h, qq, ss, depth + 1);
                    return sub[0] || null;
                }
                if (/workers\.dev|r2\.dev|r2\.cloudflarestorage\.com|googleusercontent\.com|googleapis\.com|fastdl-one\.pages\.dev|instant\.busycdn\.xyz|\.(mkv|mp4|m3u8)(\?|$)/i.test(h)) {
                    var pr = await probeVideo(h, 9000);
                    if (pr) return {
                        url: cleanUrl(pr.url), label: l, quality: qq || detectQuality(decodeURIComponentSafe(pr.url)) || '',
                        size: ss || '', verified: true, headers: { 'User-Agent': USER_AGENT, 'Referer': 'https://hubcloud.mov/' }
                    };
                    if (/fastdl-one\.pages\.dev|instant\.busycdn\.xyz|pages\.dev/i.test(h)) {
                        var land = await httpText(h, { 'User-Agent': USER_AGENT, 'Referer': 'https://hubcloud.mov/' }, 8000);
                        if (land && land.text) {
                            var raw = (land.text.match(/https?:\/\/[^"'\s<>\\]+(?:workers\.dev|r2\.dev|\.mkv|\.mp4|\.m3u8)[^"'\s<>\\]*/i) || [])[0];
                            if (raw) {
                                var pr2 = await probeVideo(cleanUrl(decodeHtmlEntities(raw)), 9000);
                                if (pr2) return { url: cleanUrl(pr2.url), label: l, quality: qq, size: ss || '', verified: true, headers: { 'User-Agent': USER_AGENT, 'Referer': 'https://hubcloud.mov/' } };
                            }
                        }
                    }
                }
                return null;
            })(href, label, q, sz).catch(function() { return null; }));
        }
    }

    var settled = await Promise.all(tasks);
    var seen = {};
    for (var k = 0; k < settled.length; k++) {
        var c = settled[k];
        if (!c || !c.url || seen[c.url]) continue;
        seen[c.url] = true;
        out.push(c);
    }
    return out;
}

function decodeBase64UrlToken(token) {
    var t = String(token || '').trim().replace(/^~/, '');
    t = t.replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    return base64Decode(t).trim();
}

async function resolveGreenMotors(url) {
    if (!url) return '';
    try {
        var lowerUrl = String(url).toLowerCase();
        if (!lowerUrl.includes('greenmotors') && (
            lowerUrl.includes('hubdrive') || lowerUrl.includes('drivehub') ||
            lowerUrl.includes('hubcloud') || lowerUrl.includes('gofile') || lowerUrl.includes('pixeldrain')
        )) return url;

        var res = await httpText(url, { 'Referer': BASE_URL + '/', 'User-Agent': USER_AGENT }, 10000);
        if (!res || !res.text) return url;
        var html = res.text;
        var sMatch = html.match(/s\s*\(\s*['"]o['"]\s*,\s*['"]([^'"]+)['"]/);
        if (sMatch && sMatch[1]) {
            var decoded = decodeGreenMotorsToken(sMatch[1]);
            if (decoded) return decoded;
        }
        var anchors = extractAnchors(html, res.url || url);
        for (var i = 0; i < anchors.length; i++) {
            var href = anchors[i].href || '';
            var lh = href.toLowerCase();
            if (lh.includes('hubdrive') || lh.includes('drivehub') || lh.includes('hubcloud') || lh.includes('gofile') || lh.includes('pixeldrain')) return href;
        }
        var eff = String(res.url || url).toLowerCase();
        if (!eff.includes('greenmotors') && (eff.includes('hubdrive') || eff.includes('drivehub') || eff.includes('hubcloud') || eff.includes('gofile') || eff.includes('pixeldrain'))) return res.url;
        return url;
    } catch (e) {
        log('GreenMotors failed: ' + (e && e.message));
        return url;
    }
}

async function search4KHDHub(title) {
    var searchUrl = BASE_URL + '/?s=' + encodeURIComponent(title);
    var res = await httpText(searchUrl, { 'User-Agent': USER_AGENT, 'Accept': 'text/html,*/*' }, 8000);
    if (!res || !res.text) return '';
    var anchors = extractAnchors(res.text, BASE_URL);
    var candidates = [];
    anchors.forEach(function(a) {
        if (a.href && !a.href.includes('/category/') && !a.href.includes('/tag/') &&
            (a.className.includes('movie-card') || a.href.includes('-series-') || a.href.includes('/series/') || a.href.includes('/tv/'))) {
            candidates.push({ url: a.href, title: a.ariaLabel || a.text });
        }
    });
    var matched = null;
    for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        if ((c.url.includes('-series-') || c.url.includes('/series/') || c.url.includes('/tv/')) && !c.url.includes('/category/')) {
            matched = c;
            break;
        }
    }
    if (!matched && candidates.length) matched = candidates[0];
    return matched ? matched.url : '';
}

function extractHtmlBlocks(html, className) {
    var blocks = [];
    if (!html) return blocks;
    var parts = String(html).split(new RegExp('class=["\'][^"\']*\\b' + className + '\\b', 'i'));
    for (var i = 1; i < parts.length; i++) {
        var chunk = parts[i];
        var endIdx = chunk.search(/class=["'][^"']*\b(?:episode-download-item|episode-item|season-item)\b/i);
        if (endIdx !== -1) chunk = chunk.substring(0, endIdx);
        else {
            endIdx = chunk.indexOf('</section>');
            if (endIdx !== -1) chunk = chunk.substring(0, endIdx);
        }
        blocks.push('<div class="' + className + '" ' + chunk);
    }
    return blocks;
}

function parseEpisodesFromDetailHtml(detailHtml, baseUrl, targetSeason, targetEpisode) {
    var rawLinks = [], foundSeasons = {};
    if (!detailHtml) return { rawLinks: rawLinks, foundSeasons: foundSeasons };
    var blocks = extractHtmlBlocks(detailHtml, 'episode-download-item');
    if (!blocks.length) blocks = extractHtmlBlocks(detailHtml, 'episode-item');
    if (!blocks.length) blocks = extractHtmlBlocks(detailHtml, 'season-item');

    blocks.forEach(function(block) {
        var textContent = decodeHtmlEntities(block.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
        var sNum = 1, eNum = 1;
        var sem = textContent.match(/s0*([1-9]\d*)e0*([1-9]\d*)/i);
        if (sem) { sNum = parseInt(sem[1], 10); eNum = parseInt(sem[2], 10); }
        foundSeasons[sNum] = true;
        if (sNum !== targetSeason || eNum !== targetEpisode) return;

        var quality = '1080p';
        var qm = textContent.match(/\b(480p|720p|1080p|2160p|4K)\b/i);
        if (qm) quality = qm[1].toLowerCase() === '4k' ? '2160p' : qm[1].toLowerCase();
        var sizeNorm = '';
        var szm = textContent.match(/([0-9.]+\s*(?:MB|GB))/i);
        if (szm) sizeNorm = szm[1].replace(/\s+/g, '').toUpperCase();

        extractAnchors(block, baseUrl).forEach(function(a) {
            var href = a.href || '';
            if (!href || href.indexOf('#') === 0 || href.indexOf('javascript:') === 0 || href.toLowerCase().includes('telegram')) return;
            var btnText = (a.text || '').toLowerCase();
            if (!btnText.includes('download') && btnText.length >= 30) return;
            rawLinks.push({ quality: quality, size: sizeNorm, url: href, season: sNum, episode: eNum });
        });
    });
    return { rawLinks: rawLinks, foundSeasons: foundSeasons };
}

function detectProvider(url) {
    var lower = String(url || '').toLowerCase();
    if (lower.includes('hubcloud.')) return 'HubCloud';
    if (lower.includes('hubdrive.')) return 'HubDrive';
    if (lower.includes('pixeldrain.')) return 'PixelDrain';
    if (lower.includes('gofile.')) return 'GoFile';
    if (lower.includes('workers.dev')) return 'CloudCDN';
    return 'Unknown';
}

async function getTvTitle(tmdbId) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var tmdbUrl = 'https://api.themoviedb.org/3/tv/' + encodeURIComponent(tmdbId) + '?api_key=' + TMDB_API_KEY + '&language=en-US';
    var j = await httpJson(tmdbUrl, { 'User-Agent': USER_AGENT, 'Accept': 'application/json' }, 7000);
    if (j && (j.name || j.original_name)) return String(j.name || j.original_name);
    var p = await httpJson(TMDB_PROXY_URL + '/tv/' + encodeURIComponent(tmdbId), { 'User-Agent': USER_AGENT, 'Accept': 'application/json' }, 7000);
    if (p && (p.name || p.original_name)) return String(p.name || p.original_name);
    return String(callArgs.title || callArgs.name || '');
}

function checkServerCache(tmdbId, season, episode) {
    var url = CACHE_API_URL + '?action=check&id=' + encodeURIComponent(tmdbId) +
        '&season=' + encodeURIComponent(season) + '&episode=' + encodeURIComponent(episode);
    return httpJson(url, { 'Accept': 'application/json', 'User-Agent': USER_AGENT }, 5000).then(function(json) {
        return !!(json && json.exists === true);
    }).catch(function() { return false; });
}

function postDataToServer(payload) {
    return safeFetch(CACHE_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': USER_AGENT },
        body: JSON.stringify(payload),
        redirect: 'follow'
    }, 5000).then(function(res) {
        if (!res || res.status !== 200) return false;
        return res.text().then(function(t) {
            try { var json = JSON.parse(t); return !!(json && json.success === true); } catch (_) { return false; }
        });
    }).catch(function() { return false; });
}

function syncPayloadToServer(payload) {
    return checkServerCache(payload.id, payload.season, payload.episode).then(function(exists) {
        if (exists) return true;
        return postDataToServer(payload);
    }).catch(function() { return false; });
}

async function resolvePayload(tmdbId, seasonArg, episodeArg) {
    var targetSeason = parseInt(seasonArg || 1, 10);
    var targetEpisode = parseInt(episodeArg || 1, 10);
    if (!isFinite(targetSeason) || !isFinite(targetEpisode)) throw new Error('Invalid season or episode');

    var tvTitle = await getTvTitle(tmdbId);
    if (!tvTitle) throw new Error('TMDB title not found');

    var seriesUrl = await search4KHDHub(tvTitle);
    if (!seriesUrl) throw new Error('4KHDHub series not found');

    var detailRes = await httpText(seriesUrl, { 'User-Agent': USER_AGENT, 'Accept': 'text/html,*/*' }, 10000);
    if (!detailRes || !detailRes.text) throw new Error('4KHDHub detail fetch failed');

    var parsed = parseEpisodesFromDetailHtml(detailRes.text, BASE_URL, targetSeason, targetEpisode);
    if (!parsed.foundSeasons[targetSeason]) throw new Error('Season not found');
    if (!parsed.rawLinks.length) throw new Error('Episode not found');

    var payload = {
        success: true,
        id: String(tmdbId),
        type: 'tv',
        season: targetSeason,
        episode: targetEpisode,
        count: parsed.rawLinks.length,
        data: parsed.rawLinks.map(function(link) {
            return { name: tvTitle + ' S' + String(targetSeason).padStart(2, '0') + 'E' + String(targetEpisode).padStart(2, '0'), url: link.url, provider: detectProvider(link.url), quality: link.quality, size: link.size };
        })
    };

    return { payload: payload, rawLinks: parsed.rawLinks, tvTitle: tvTitle, targetSeason: targetSeason, targetEpisode: targetEpisode };
}

async function resolveLinkToStreams(link, tvTitle, targetSeason, targetEpisode) {
    var finalUrl = link.url;
    var lower = String(finalUrl || '').toLowerCase();
    if (lower.indexOf('greenmotors.') >= 0) {
        finalUrl = await resolveGreenMotors(finalUrl);
        if (!finalUrl || String(finalUrl).toLowerCase().indexOf('greenmotors.') >= 0) return [];
    }
    var q = normalizeQuality(link.quality) || detectQuality(link.url) || '';
    var candidates = await resolveHubDirect(finalUrl, q, link.size || '', 0);
    var out = [];
    for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        var u = cleanUrl(c.url);
        out.push({
            name: 'DooFlix 4KHDHub | ' + (c.label || 'HubCloud') + ' | ' + (c.quality || 'Auto') + (c.size ? ' | ' + c.size : ''),
            title: tvTitle + ' S' + String(targetSeason).padStart(2, '0') + 'E' + String(targetEpisode).padStart(2, '0') + ' - DooFlix 4KHDHub [' + (c.label || 'HubCloud') + ']',
            url: u,
            quality: c.quality || 'Auto',
            type: /\.m3u8(\?|$)/i.test(u) ? 'm3u8' : (/\.mp4(\?|$)/i.test(u) ? 'mp4' : 'mkv'),
            provider: 'dooflix_4khdhub',
            language: 'Multi',
            verified: !!c.verified,
            headers: c.headers || { 'User-Agent': USER_AGENT }
        });
    }
    return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        if (!tmdbId || mediaType !== 'tv') return [];
        var resolved = await resolvePayload(tmdbId, season, episode);
        var syncTask = syncPayloadToServer(resolved.payload).catch(function() { return false; });

        // Limit raw link resolution to 8 unique hub links (4KHDHub often has HubCloud + mirror pairs).
        var rawLinks = resolved.rawLinks.slice(0, 8);
        var tasks = rawLinks.map(function(link) {
            return resolveLinkToStreams(link, resolved.tvTitle, resolved.targetSeason, resolved.targetEpisode).catch(function() { return []; });
        });
        var settled = await Promise.all(tasks);
        try { await syncTask; } catch (_) {}

        var seen = {}, streams = [];
        for (var i = 0; i < settled.length; i++) {
            for (var j = 0; j < settled[i].length; j++) {
                var s = settled[i][j];
                if (!s || !s.url || seen[s.url]) continue;
                seen[s.url] = true;
                streams.push(s);
            }
        }
        streams.sort(function(a, b) {
            var qa = qualityRank(a.quality), qb = qualityRank(b.quality);
            if (qa !== qb) return qb - qa;
            if (!!b.verified !== !!a.verified) return (b.verified ? 1 : 0) - (a.verified ? 1 : 0);
            return 0;
        });
        streams.forEach(function(s) { delete s.verified; });
        return streams;
    } catch (e) {
        log('Error: ' + (e && e.message ? e.message : String(e)));
        return [];
    }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;

/* ===== Nuvio entry wrapper: dual contract + hard deadline (added) ===== */
var __DEADLINE_MS = 20000;
function __normalizeCallArgs(a, b, c, d, e) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var info = {};
    if (a && typeof a === 'object') { Object.assign(info, callArgs, a); }
    else {
        Object.assign(info, callArgs);
        if (a !== undefined && a !== null && a !== '') info.tmdbId = a;
        if (b) info.mediaType = b;
        if (c !== undefined && c !== null && c !== '') info.season = c;
        if (d !== undefined && d !== null && d !== '') info.episode = d;
        if (e && typeof e === 'object') Object.assign(info, e);
    }
    return info;
}
function __pickArg(obj, keys) {
    for (var i = 0; i < keys.length; i++) { var v = obj[keys[i]]; if (v !== undefined && v !== null && v !== '') return v; }
    return '';
}
function __withDeadline(promise, ms) {
    return new Promise(function(resolve) {
        var done = false;
        var timer = setTimeout(function() { if (!done) { done = true; resolve([]); } }, ms);
        Promise.resolve(promise).then(function(v) { if (!done) { done = true; clearTimeout(timer); resolve(v || []); } },
                                     function() { if (!done) { done = true; clearTimeout(timer); resolve([]); } });
    });
}
var __baseGetStreams = getStreams;
getStreams = async function(mediaInfo, mediaType, season, episode, extraArgs) {
    var info = __normalizeCallArgs(mediaInfo, mediaType, season, episode, extraArgs);
    var tmdbId = String(__pickArg(info, ['tmdbId', 'tmdb_id', 'tmdbID', 'id']) || '').trim();
    if (!tmdbId || /^tt\d+/i.test(tmdbId)) return [];
    var type = String(__pickArg(info, ['mediaType', 'media_type', 'type']) || 'movie').toLowerCase();
    var sNum = Number(__pickArg(info, ['season', 'seasonNumber', 'season_number'])) || 1;
    var eNum = Number(__pickArg(info, ['episode', 'episodeNumber', 'episode_number'])) || 1;
    try { return await __withDeadline(__baseGetStreams(tmdbId, type, sNum, eNum, info), __DEADLINE_MS); }
    catch (_) { return []; }
};
if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
