/**
 * FlixFox Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension FlixFox.
 *
 * API: https://api.fxmox.com (backup https://api.humzm.com)
 *   key   GET /v0.1/system/getSecurityKey/1 -> base64(data) + "T!BgJB" = AES-128 key/IV
 *   API responses are base64(AES-CBC/PKCS5) with padding spaces/tabs around JSON.
 *   search /film-api/v2.1.2/movie/searchByKeyword
 *   detail /film-api/v2.1.2/movie?movieId= (seasons[] -> season movieId -> episodes[])
 *   video  POST /film-api/v2.0.7/movie/getVideo2 {movieId, episodeId, resolution 1..4,...}
 */

/* =========================================================================
   CONFIG BLOCK: If the API changes host/key suffix, update ONLY here.
   ========================================================================= */
var HOSTS = ['https://api.fxmox.com', 'https://api.humzm.com'];
var PKG = 'com.tenacious.flixfox';
var VERSION = '2.1.4';
var CHANNEL = 'googleplay';
var DEVICE = '7f3c9a2b5d8e4f10a6c1b9d2e3f40758';
var SIGN = '711C0EFB78E89D8399A7CD3CD1EC81AEA8D2FB57';
var KEY_SUFFIX = 'T!BgJB';
var FALLBACK_KEY = 'ZkpBVG0qa2dmSg==';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var API_UA = 'okhttp/4.12.0';
var LINK_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
var keyCache = null;

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 7000;
    var timer;
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

function b64ToBytes(s) {
    s = String(s || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function bytesConcat(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0); out.set(b, a.length);
    return out;
}

async function getKey() {
    if (keyCache) return keyCache;
    var encoded = FALLBACK_KEY;
    try {
        var res = await safeFetch(HOSTS[0] + '/v0.1/system/getSecurityKey/1?clientType=1&packageName=' + PKG + '&lang=en-US&channel=' + CHANNEL, {
            headers: { 'User-Agent': API_UA, 'Accept': 'application/json' }
        }, 4500);
        if (res && res.ok) {
            var j = await res.json();
            if (j && j.data) encoded = j.data;
        }
    } catch (_) {}
    var raw = b64ToBytes(encoded);
    var key, suffix = new Uint8Array(KEY_SUFFIX.length);
    for (var i = 0; i < KEY_SUFFIX.length; i++) suffix[i] = KEY_SUFFIX.charCodeAt(i);
    key = bytesConcat(raw, suffix);
    if (key.length !== 16) key = bytesConcat(b64ToBytes(FALLBACK_KEY), suffix);
    keyCache = key;
    return key;
}

async function decryptPayload(body, key) {
    try {
        var raw = b64ToBytes(body);
        var subtle = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto.subtle : globalThis.crypto.subtle;
        var ck = await subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['decrypt']);
        var dec = await subtle.decrypt({ name: 'AES-CBC', iv: key }, ck, raw);
        var text = new TextDecoder().decode(dec);
        var starts = [text.indexOf('{'), text.indexOf('[')].filter(function(x) { return x >= 0; });
        if (!starts.length) return null;
        var start = Math.min.apply(null, starts);
        var ends = [text.lastIndexOf('}'), text.lastIndexOf(']')].filter(function(x) { return x >= start; });
        if (!ends.length) return null;
        return text.slice(start, Math.max.apply(null, ends) + 1);
    } catch (_) { return null; }
}

function apiHeaders() {
    return {
        'User-Agent': API_UA,
        'Accept': 'application/json',
        'version': VERSION,
        'clientType': '1',
        'deviceId': DEVICE,
        'guid': DEVICE,
        'channel': CHANNEL,
        'timestamp': String(Date.now()),
        'nonce': String(Math.floor(100000 + Math.random() * 900000))
    };
}

async function fetchApi(path, extra, postBody, timeoutMs) {
    var key = await getKey();
    var common = 'clientType=1&packageName=' + PKG + '&lang=en-US&channel=' + CHANNEL + (postBody ? '' : '&mode=1');
    for (var h = 0; h < HOSTS.length; h++) {
        var url = HOSTS[h] + path + '?' + common + (extra ? '&' + extra : '');
        try {
            var opts = { headers: apiHeaders() };
            if (postBody) {
                opts.method = 'POST';
                opts.headers = Object.assign({}, opts.headers, { 'Content-Type': 'application/json; charset=utf-8' });
                opts.body = postBody;
            }
            var res = await safeFetch(url, opts, timeoutMs || 8000);
            if (!res || res.status !== 200) continue;
            var text = await res.text();
            var jsonText = await decryptPayload(text, key);
            if (!jsonText) continue;
            var parsed = JSON.parse(jsonText);
            return parsed;
        } catch (_) {}
    }
    return null;
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/\((19|20)\d{2}\)/g, '').replace(/\([^)]*\)/g, '').trim(); }
function yearOfMillis(ms) { if (!ms || ms <= 0) return ''; var y = new Date(Number(ms)).getFullYear(); return isFinite(y) ? String(y) : ''; }

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || '';
    var origTitle = extraArgs.originalTitle || '';
    if (!title && tmdbId) {
        var type = mediaType === 'movie' ? 'movie' : 'tv';
        try {
            var res = await safeFetch(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', { headers: { 'User-Agent': LINK_UA } }, 3200);
            if (res && res.ok) {
                var data = await res.json();
                title = data.title || data.name || '';
                origTitle = data.original_title || data.original_name || '';
                year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
            }
        } catch (_) {}
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '' };
}

function scoreRow(row, meta, isMovie) {
    var rt = normalize(row.title);
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (rt && tt && rt === tt) score += 100;
    else if (rt && tt && (rt.indexOf(tt) >= 0 || tt.indexOf(rt) >= 0)) score += 55;
    if (ot && rt && rt.indexOf(ot) >= 0) score += 35;
    var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
    var hits = 0;
    tw.forEach(function(w) { if (rt.indexOf(w) >= 0) hits++; });
    if (tw.length) score += Math.round(35 * hits / tw.length);
    var ry = yearOfMillis(row.publishTime);
    if (meta.year && ry) score += ry === String(meta.year) ? 30 : (Math.abs(parseInt(ry, 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var rowIsSeries = Number(row.movieType) !== 2;
    if (isMovie && !rowIsSeries) score += 15;
    if (!isMovie && rowIsSeries) score += 15;
    return score;
}

function qualityFromResolution(res) {
    return { 1: '480p', 2: '720p', 3: '1080p', 4: '4K 2160p' }[res] || 'Auto';
}

function qualityFromUrl(url, res) {
    var m = String(url || '').match(/\/(\d{3,4})\//);
    if (m && Number(m[1]) >= 144 && Number(m[1]) <= 4320) {
        var h = Number(m[1]);
        if (h >= 2000) return '4K 2160p';
        if (h >= 1300) return '1440p';
        return h + 'p';
    }
    return qualityFromResolution(res);
}

function cleanData(resp) { return resp && resp.data ? resp.data : null; }

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1;
        var eNum = Number(episode) || 1;
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);

        var rows = [];
        var queries = [meta.title, stripTitle(meta.title)];
        for (var qi = 0; qi < queries.length && !rows.length; qi++) {
            var sr = await fetchApi('/film-api/v2.1.2/movie/searchByKeyword', 'keyword=' + encodeURIComponent(queries[qi].trim()) + '&page=1&size=20', null, 5500);
            var sd = cleanData(sr);
            if (sd && Array.isArray(sd.rows)) rows = sd.rows.filter(function(r) { return r && r.id && r.title; });
        }
        if (!rows.length) return [];
        rows.sort(function(a, b) { return scoreRow(b, meta, isMovie) - scoreRow(a, meta, isMovie); });
        var best = rows[0];
        var movieId = String(best.id).trim();

        var detResp = await fetchApi('/film-api/v2.1.2/movie', 'movieId=' + encodeURIComponent(movieId), null, 5500);
        var detail = cleanData(detResp);
        if (!detail) return [];

        var episodeId = '';
        var videoMovieId = movieId;
        var episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
        var seasonObjects = Array.isArray(detail.seasons) ? detail.seasons : [];
        var isSeries = Number(best.movieType) !== 2 || seasonObjects.length > 0 || (episodes.length > 1 && !isMovie);

        if (isSeries) {
            var episodeFound = null;
            if (seasonObjects.length) {
                var seasonObj = seasonObjects.find(function(s) { return Number(s.number) === sNum; }) || seasonObjects[0];
                if (seasonObj && seasonObj.movieId) {
                    videoMovieId = String(seasonObj.movieId).trim();
                    var sResp = await fetchApi('/film-api/v2.1.2/movie', 'movieId=' + encodeURIComponent(String(seasonObj.movieId)), null, 5500);
                    var sData = cleanData(sResp);
                    if (sData && Array.isArray(sData.episodes)) {
                        episodes = sData.episodes;
                        episodeFound = episodes.find(function(e) { return Number(e.number) === eNum; }) || episodes[eNum - 1] || episodes[0];
                    }
                }
            }
            if (!episodeFound) episodeFound = episodes.find(function(e) { return Number(e.number) === eNum; }) || episodes[eNum - 1] || episodes[0];
            if (!episodeFound) return [];
            episodeId = String(episodeFound.id || '0');
        } else {
            var epObj = episodes.find(function(e) { return Array.isArray(e.videos) && e.videos.length > 0; }) || episodes[0];
            episodeId = epObj ? String(epObj.id || '0') : '0';
        }

        var resolutions = [1, 2, 3, 4];
        var results = await Promise.all(resolutions.map(function(res) {
            var body = JSON.stringify({
                movieId: videoMovieId,
                episodeId: episodeId,
                resolution: String(res),
                mode: '1',
                androidVersion: '13',
                isNewUser: 'false',
                appMarket: 'Google',
                woolUser: 'false',
                packageName: PKG,
                clientType: '1',
                apkSignKey: SIGN
            });
            return fetchApi('/film-api/v2.0.7/movie/getVideo2', '', body, 6500).then(function(r) {
                return { res: res, video: cleanData(r) };
            }).catch(function() { return { res: res, video: null }; });
        }));

        var streams = [], seen = {}, subtitles = [], seenSubs = {};
        for (var i = 0; i < results.length; i++) {
            var video = results[i].video;
            if (!video || video.isPreview === true) continue;
            var url = String(video.videoUrl || '');
            if (!/^https?:\/\//i.test(url)) continue;
            var quality = qualityFromUrl(url, results[i].res);
            var key = url + '|' + quality;
            if (seen[key]) continue;
            seen[key] = true;
            var type = /\.m3u8(\?|$)/i.test(url) ? 'm3u8' : 'mp4';
            var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
            var __st = {
                name: 'FlixFox | Server • [MULTI] (' + quality + ')',
                title: isSeries
                    ? meta.title + ' ' + epTag + ' [MULTI] - FlixFox [' + quality + ']'
                    : meta.title + ' (' + (meta.year || '2024') + ')' + ' [MULTI] - FlixFox [' + quality + ']',
                url: url,
                quality: quality,
                type: type,
                provider: 'flixfox',
                language: 'multi',
                headers: { 'User-Agent': LINK_UA }
            };
            streams.push(__st);
            __pushPartial(__st);
            var subs = Array.isArray(video.subtitles) ? video.subtitles : [];
            for (var si = 0; si < subs.length; si++) {
                var su = String((subs[si] && subs[si].url) || '');
                if (!/^https?:\/\//i.test(su) || seenSubs[su]) continue;
                seenSubs[su] = true;
                subtitles.push({ url: su, lang: String(subs[si].title || subs[si].abbreviate || 'Unknown') });
            }
        }
        if (subtitles.length) streams.forEach(function(s) { s.subtitles = subtitles; });
        return streams;
    } catch (_) {
        return [];
    }
}

var __PARTIAL = [];
var __DEADLINE_MS = 20000;
function __pushPartial(st) { if (st && st.url && __PARTIAL.indexOf(st) < 0) __PARTIAL.push(st); }
function __normalizeCallArgs(a, b, c, d, e) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var info = {};
    if (a && typeof a === 'object') Object.assign(info, callArgs, a);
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
        var timer = setTimeout(function() { if (!done) { done = true; resolve(__PARTIAL.slice()); } }, ms);
        Promise.resolve(promise).then(function(v) {
            if (!done) {
                done = true; clearTimeout(timer);
                var arr = Array.isArray(v) ? v.slice() : [];
                __PARTIAL.forEach(function(x) { if (arr.indexOf(x) < 0) arr.push(x); });
                resolve(arr);
            }
        }, function() { if (!done) { done = true; clearTimeout(timer); resolve(__PARTIAL.slice()); } });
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
    __PARTIAL = [];
    try {
        return await __withDeadline(__baseGetStreams(tmdbId, type, sNum, eNum, info), __DEADLINE_MS);
    } catch (_) { return __PARTIAL.slice(); }
};
if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
