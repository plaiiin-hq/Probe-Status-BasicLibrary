// I/O starvation on the agent host.
//
// System CPU counts iowait as idle, so a host whose CPUs spend 40% of their time waiting on the
// disk reads as quiet there. Measured 2026-09-19 on a production host: 39-45% iowait, 8 processes
// blocked, ~418 MB/s of sustained reads — and a mirror endpoint that normally answers in 0.2 s
// timing out at 30 s, with nothing on the board. This is the probe that shows it.
//
// State is graded on iowait by default. Disk busy share and blocked processes are shown always and
// graded only when their thresholds are set: 100% busy on an SSD is not by itself starvation.

function check(ctx) {
  // An agent built before ctx.host.io() existed. UNKNOWN, not OK: "we cannot see" must never read
  // as "all fine", and not ERROR: nothing is known to be wrong with the host.
  if (typeof ctx.host.io !== 'function') {
    return {
      state: 'UNKNOWN',
      message: 'Agent predates I/O metrics — redeploy the agent to measure this',
      streamValues: {}
    }
  }

  var io = ctx.host.io()
  if (!io || io.get('procsBlocked') == null) {
    return {
      state: 'UNKNOWN',
      message: 'No I/O metrics on this platform (Linux /proc only)',
      streamValues: {}
    }
  }

  var p = ctx.params || {}
  var iowaitWarn = num(p.iowait_warn, 20)
  var iowaitError = num(p.iowait_error, 40)
  var utilWarn = num(p.util_warn, 0)
  var utilError = num(p.util_error, 0)
  var blockedWarn = num(p.blocked_warn, 0)

  var sv = {}
  var parts = []
  var worst = 'OK'

  var iowait = io.get('iowaitPercent')
  if (iowait == null) {
    // Rates need two samples; the agent's first collect has only one. Absent is not zero.
    return {
      state: 'UNKNOWN',
      message: 'Warming up — iowait needs two samples',
      streamValues: {}
    }
  }
  iowait = Number(iowait)
  var iowaitState = grade(iowait, iowaitWarn, iowaitError)
  sv[''] = { state: iowaitState, value: '' + (iowait / 100) }
  worst = worse(worst, iowaitState)
  parts.push('iowait ' + iowait.toFixed(1) + '%')

  var blocked = Number(io.get('procsBlocked'))
  var blockedState = (blockedWarn > 0 && blocked >= blockedWarn) ? 'WARNING' : 'OK'
  sv['blocked'] = { state: blockedState, value: '' + blocked }
  worst = worse(worst, blockedState)
  parts.push(blocked + ' blocked')

  var readBps = io.get('readBytesPerSec')
  if (readBps != null) sv['read'] = { state: 'OK', value: '' + readBps }
  var writeBps = io.get('writeBytesPerSec')
  if (writeBps != null) sv['write'] = { state: 'OK', value: '' + writeBps }

  var busiestUtil = io.get('busiestUtilPercent')
  if (busiestUtil != null) {
    busiestUtil = Number(busiestUtil)
    var utilState = grade(busiestUtil, utilWarn, utilError)
    sv['util'] = { state: utilState, value: '' + (busiestUtil / 100) }
    worst = worse(worst, utilState)
    parts.push(io.get('busiestDisk') + ' ' + busiestUtil.toFixed(0) + '% busy')
  }
  if (readBps != null) parts.push(mb(readBps) + ' read')

  var disks = io.get('disks')
  if (disks) {
    for (var i = 0; i < disks.length; i++) {
      var d = disks[i]
      var key = 'disk/' + d.get('name')
      var du = Number(d.get('utilPercent'))
      sv[key + '/util'] = { state: grade(du, utilWarn, utilError), value: '' + (du / 100) }
      sv[key + '/read'] = { state: 'OK', value: '' + d.get('readBytesPerSec') }
      sv[key + '/write'] = { state: 'OK', value: '' + d.get('writeBytesPerSec') }
    }
  }

  // PSI only where the kernel has it (older kernels do not). Reported, not graded: iowait
  // above already grades the same condition on every Linux host.
  var some10 = io.get('pressureSome10')
  if (some10 != null) sv['pressure/some10'] = { state: 'OK', value: '' + (some10 / 100) }
  var full10 = io.get('pressureFull10')
  if (full10 != null) sv['pressure/full10'] = { state: 'OK', value: '' + (full10 / 100) }

  return { state: worst, message: parts.join(' · '), streamValues: sv }
}

function num(v, fallback) {
  var n = Number(v)
  return (v == null || isNaN(n)) ? fallback : n
}

// Thresholds of 0 mean "do not alert", as in System Disk.
function grade(value, warn, error) {
  if (value == null) return 'OK'
  if (error > 0 && value >= error) return 'ERROR'
  if (warn > 0 && value >= warn) return 'WARNING'
  return 'OK'
}

function worse(a, b) {
  var rank = { OK: 0, UNKNOWN: 1, WARNING: 2, ERROR: 3 }
  return (rank[b] || 0) > (rank[a] || 0) ? b : a
}

function mb(bytesPerSec) {
  return (bytesPerSec / 1048576).toFixed(1) + ' MB/s'
}
