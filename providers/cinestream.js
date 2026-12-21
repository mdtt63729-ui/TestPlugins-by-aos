if (typeof global === 'undefined') { var global = globalThis; }
/**
 * cinestream - Built from src/cinestream/
 * Generated: 2026-04-03T00:33:53.557Z
 */
var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// src/cinestream/index.js
var TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
var TMDB_BASE_URL = "https://api.themoviedb.org/3";
var API_BASE = "https://webstreamr.hayd.uk";
var HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept": "application/json"
};
function getIMDBId(tmdbId, mediaType) {
  return __async(this, null, function* () {
    var _a;
    const url = `${TMDB_BASE_URL}/${mediaType}/${tmdbId}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`;
    const res = yield fetch(url, { headers: { "Accept": "application/json" } });
    const data = yield res.json();
    return {
      imdbId: (_a = data.external_ids) == null ? void 0 : _a.imdb_id,
      title: mediaType === "tv" ? data.name : data.title
    };
  });
}
function getStreams(tmdbId, mediaType = "movie", season = null, episode = null) {
  return __async(this, null, function* () {
    try {
      const info = yield getIMDBId(tmdbId, mediaType);
      if (!info.imdbId)
        return [];
      let apiUrl = "";
      if (mediaType === "movie") {
        apiUrl = `${API_BASE}/stream/movie/${info.imdbId}.json`;
      } else {
        apiUrl = `${API_BASE}/stream/series/${info.imdbId}:${season}:${episode}.json`;
      }
      console.log(`[CineStream] Fetching: ${apiUrl}`);
      const res = yield fetch(apiUrl, { headers: HEADERS });
      if (!res.ok)
        return [];
      const data = yield res.json();
      const streams = data.streams || [];
      return streams.map((s) => {
        var _a, _b;
        return {
          name: `CS [${s.name.split("|").pop().trim()}]`,
          title: s.title.split("\n")[0],
          url: s.url,
          quality: s.title.includes("1080p") ? "1080p" : s.title.includes("720p") ? "720p" : "Auto",
          headers: ((_b = (_a = s.behaviorHints) == null ? void 0 : _a.proxyHeaders) == null ? void 0 : _b.request) || { "Referer": API_BASE }
        };
      });
    } catch (e) {
      console.error("[CineStream] Error:", e.message);
      return [];
    }
  });
}
if (typeof module !== "undefined" && module.exports) {

} else {
  global.getStreams = { getStreams };
}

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
