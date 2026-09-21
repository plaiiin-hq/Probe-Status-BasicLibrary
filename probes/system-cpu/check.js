function check(ctx) {
  var cpu = ctx.host.cpu()
  var util = (cpu.get('utilizationPercent') || 0) / 100
  var sv = {}
  sv[''] = { state: 'OK', value: '' + util }
  var la = cpu.get('loadAverage')
  if (la) sv['loadAverage'] = { state: 'OK', value: '' + la }
  var l1 = cpu.get('load1m')
  if (l1) sv['load/1m'] = { state: 'OK', value: '' + l1 }
  var l5 = cpu.get('load5m')
  if (l5) sv['load/5m'] = { state: 'OK', value: '' + l5 }
  var l15 = cpu.get('load15m')
  if (l15) sv['load/15m'] = { state: 'OK', value: '' + l15 }

  var perCore = cpu.get('perCore')
  if (perCore) {
    for (var i = 0; i < perCore.length; i++) {
      var cu = perCore[i].get('utilizationPercent')
      if (cu != null) {
        sv['core/' + (i + 1)] = { state: 'OK', value: '' + (cu / 100) }
      }
    }
  }

  return {
    state: 'OK',
    message: (util * 100).toFixed(1) + '%',
    streamValues: sv
  }
}
