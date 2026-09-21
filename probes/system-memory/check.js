function check(ctx) {
  var mem = ctx.host.memory()
  var pct = (mem.get('usedPercent') || 0) / 100
  var sv = {}
  sv[''] = { state: 'OK', value: '' + pct }
  if (mem.get('usedBytes')) sv['used'] = { state: 'OK', value: '' + mem.get('usedBytes') }
  if (mem.get('totalBytes')) sv['total'] = { state: 'OK', value: '' + mem.get('totalBytes') }
  if (mem.get('totalBytes') && mem.get('usedBytes')) sv['free'] = { state: 'OK', value: '' + (mem.get('totalBytes') - mem.get('usedBytes')) }
  if (mem.get('swapUsedPercent') != null) sv['swap/percent'] = { state: 'OK', value: '' + (mem.get('swapUsedPercent') / 100) }
  if (mem.get('swapTotalBytes')) sv['swap/total'] = { state: 'OK', value: '' + mem.get('swapTotalBytes') }

  return {
    state: 'OK',
    message: (pct * 100).toFixed(1) + '%',
    streamValues: sv
  }
}
