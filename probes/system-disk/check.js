function check(ctx) {
  var disks = ctx.host.disks()
  if (!disks || disks.length === 0) {
    return { state: 'OK', message: 'No disks', streamValues: { '': { state: 'OK', value: '0' } } }
  }

  var p = ctx.params || {}
  var thresholds = {
    internal: { warn: (p.internal_warn || 80) / 100, error: (p.internal_error || 90) / 100 },
    external: { warn: (p.external_warn || 0) / 100, error: (p.external_error || 0) / 100 },
    network:  { warn: (p.network_warn  || 0) / 100, error: (p.network_error  || 0) / 100 },
    unknown:  { warn: 0, error: 0 }
  }
  var ignoreVirtual = p.ignore_virtual !== false
  var ignoreUnknown = !!p.ignore_unknown

  var sv = {}
  var worstState = 'OK'
  var worstPct = 0
  var worstMount = ''

  function evalState(pct, source) {
    var t = thresholds[source] || thresholds.unknown
    if (t.error > 0 && pct >= t.error) return 'ERROR'
    if (t.warn > 0 && pct >= t.warn) return 'WARNING'
    return 'OK'
  }

  function worseState(a, b) {
    var rank = { OK: 0, WARNING: 1, ERROR: 2 }
    return (rank[b] || 0) > (rank[a] || 0) ? b : a
  }

  for (var i = 0; i < disks.length; i++) {
    var d = disks[i]
    var pct = d.get('usedPercent')
    if (pct == null) pct = 0
    pct = pct / 100
    var mount = d.get('mount')
    if (mount == null) mount = '/'
    var fsType = d.get('type') || 'unknown'
    var source = d.get('source') || 'unknown'

    if (ignoreVirtual && source === 'virtual') continue
    if (ignoreUnknown && source === 'unknown') continue

    var diskState = evalState(pct, source)

    // Escape slashes in mount path
    var key = mount === '/' ? 'root' : ('' + mount).replace(/^\//,'').replace(/\//g, '\\/')

    sv[key + '/percent'] = { state: diskState, value: '' + pct }
    sv[key + '/type'] = { state: 'OK', value: '' + fsType }
    sv[key + '/source'] = { state: 'OK', value: '' + source }
    var usedBytes = d.get('usedBytes')
    if (usedBytes != null) sv[key + '/used'] = { state: diskState, value: '' + usedBytes }
    var totalBytes = d.get('totalBytes')
    if (totalBytes != null) sv[key + '/total'] = { state: 'OK', value: '' + totalBytes }

    worstState = worseState(worstState, diskState)
    if (pct > worstPct) { worstPct = pct; worstMount = '' + mount }
  }

  sv[''] = { state: worstState, value: '' + worstPct }

  return {
    state: worstState,
    message: (worstPct * 100).toFixed(1) + '% (' + worstMount + ')',
    streamValues: sv
  }
}
