/**
 * zz-probe — diagnostic provider.
 * Does exactly one fast HTTPS request and reports how long it took.
 * If the app shows this as OK in < 3s, the JS fetch bridge works.
 * If it hangs until the deadline, the bridge is broken in the app.
 */
var PROBE_URL = 'https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/quick-js/manifest.json';

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    var t0 = Date.now();
    try {
        var res = await fetch(PROBE_URL, { headers: { 'User-Agent': 'PrimeBox-Probe/1.0' } });
        var ms = Date.now() - t0;
        var body = '';
        try { body = await res.text(); } catch (_) {}
        console.log('[probe] status=' + (res && res.status) + ' bytes=' + (body ? body.length : 0) + ' ms=' + ms);
        return [{
            name: 'Probe',
            title: 'Probe OK · HTTP ' + (res && res.status) + ' · ' + ms + 'ms · ' + (body ? body.length : 0) + ' bytes',
            url: PROBE_URL,
            quality: 'Auto',
            type: 'direct'
        }];
    } catch (e) {
        var failMs = Date.now() - t0;
        console.log('[probe] FAILED after ' + failMs + 'ms: ' + (e && e.message ? e.message : e));
        return [];
    }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
