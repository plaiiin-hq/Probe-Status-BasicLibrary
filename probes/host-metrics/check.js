function check(ctx) {
  // CPU & load — works on Linux and macOS
  var cpuPercent = 0
  var load1 = 0, load5 = 0, load15 = 0

  var uptimeRes = ctx.shell.run('uptime')
  if (uptimeRes.ok) {
    var match = uptimeRes.stdout.match(/load averages?:\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/)
    if (match) {
      load1 = parseFloat(match[1])
      load5 = parseFloat(match[2])
      load15 = parseFloat(match[3])
    }
  }

  // CPU usage — try /proc/stat (Linux) first, fall back to top (macOS)
  var cpuRes = ctx.shell.run('cat /proc/stat 2>/dev/null | head -1')
  if (cpuRes.ok && cpuRes.stdout.startsWith('cpu ')) {
    var parts = cpuRes.stdout.trim().split(/\s+/)
    var user = parseInt(parts[1]) + parseInt(parts[2])
    var system = parseInt(parts[3])
    var idle = parseInt(parts[4])
    var total = user + system + idle + parseInt(parts[5] || 0) + parseInt(parts[6] || 0) + parseInt(parts[7] || 0)
    cpuPercent = total > 0 ? parseFloat(((total - idle) / total).toFixed(4)) : 0
  } else {
    // macOS fallback
    var topRes = ctx.shell.run("top -l 1 -n 0 | grep 'CPU usage'")
    if (topRes.ok) {
      var cpuMatch = topRes.stdout.match(/([\d.]+)% idle/)
      if (cpuMatch) cpuPercent = parseFloat(((100 - parseFloat(cpuMatch[1])) / 100).toFixed(4))
    }
  }

  // Memory
  var memUsed = 0, memTotal = 0, memPercent = 0
  var memRes = ctx.shell.run('cat /proc/meminfo 2>/dev/null')
  if (memRes.ok && memRes.stdout.indexOf('MemTotal') >= 0) {
    // Linux
    var totalMatch = memRes.stdout.match(/MemTotal:\s+(\d+)/)
    var availMatch = memRes.stdout.match(/MemAvailable:\s+(\d+)/)
    if (totalMatch && availMatch) {
      memTotal = parseInt(totalMatch[1]) * 1024
      var memAvail = parseInt(availMatch[1]) * 1024
      memUsed = memTotal - memAvail
      memPercent = parseFloat((memUsed / memTotal).toFixed(4))
    }
  } else {
    // macOS
    var vmRes = ctx.shell.run("vm_stat | head -5")
    var sysctlRes = ctx.shell.run("sysctl -n hw.memsize")
    if (sysctlRes.ok) {
      memTotal = parseInt(sysctlRes.stdout.trim())
      if (vmRes.ok) {
        var freeMatch = vmRes.stdout.match(/Pages free:\s+(\d+)/)
        var inactiveMatch = vmRes.stdout.match(/Pages inactive:\s+(\d+)/)
        var pageSize = 16384 // ARM Mac default
        var freePages = (freeMatch ? parseInt(freeMatch[1]) : 0) + (inactiveMatch ? parseInt(inactiveMatch[1]) : 0)
        memUsed = memTotal - (freePages * pageSize)
        memPercent = parseFloat((memUsed / memTotal).toFixed(4))
      }
    }
  }

  // Disk — pick the worst real filesystem (skip tiny/virtual mounts)
  // macOS splits root into many volumes; the "Data" volume is what users care about
  var diskUsed = 0, diskTotal = 0, diskPercent = 0
  var dfRes = ctx.shell.run("df -B1 -P -t ext4 -t ext3 -t xfs -t btrfs -t zfs 2>/dev/null || df -k 2>/dev/null")
  if (dfRes.ok) {
    var lines = dfRes.stdout.trim().split('\n')
    var byteMode = lines[0] && lines[0].indexOf('1024') < 0 // df -B1 is byte; df -k is kilobyte
    var bestPercent = 0
    for (var i = 1; i < lines.length; i++) {
      var cols = lines[i].trim().split(/\s+/)
      if (cols.length < 6) continue
      var total = parseInt(cols[1])
      var used = parseInt(cols[2])
      var mount = cols[cols.length - 1]
      if (!total || total < 1024 * 1024) continue // skip tiny mounts
      // Skip virtual / read-only system volumes
      if (mount.indexOf('/dev') === 0) continue
      if (mount.indexOf('/System/Volumes/') === 0 && mount !== '/System/Volumes/Data') continue
      if (mount.indexOf('/Library/Developer/CoreSimulator') === 0) continue
      if (!byteMode) { total *= 1024; used *= 1024 }
      var pct = used / total
      if (pct > bestPercent) {
        bestPercent = pct
        diskTotal = total
        diskUsed = used
        diskPercent = parseFloat(pct.toFixed(4))
      }
    }
  }

  // Uptime in seconds
  var uptimeSeconds = 0
  var uptimeSecRes = ctx.shell.run('cat /proc/uptime 2>/dev/null')
  if (uptimeSecRes.ok) {
    uptimeSeconds = parseInt(parseFloat(uptimeSecRes.stdout.split(' ')[0]))
  } else {
    var bootRes = ctx.shell.run("sysctl -n kern.boottime 2>/dev/null")
    if (bootRes.ok) {
      var secMatch = bootRes.stdout.match(/sec\s*=\s*(\d+)/)
      if (secMatch) uptimeSeconds = Math.floor(Date.now() / 1000) - parseInt(secMatch[1])
    }
  }

  // Stream values
  var sv = {
    cpu: { state: cpuPercent > 0.9 ? 'WARNING' : 'OK', value: '' + cpuPercent },
    'load/1m': { state: 'OK', value: '' + load1 },
    'load/5m': { state: 'OK', value: '' + load5 },
    'load/15m': { state: 'OK', value: '' + load15 },
    'memory/percent': { state: memPercent > 0.9 ? 'WARNING' : 'OK', value: '' + memPercent },
    'memory/used': { state: 'OK', value: '' + memUsed },
    'memory/total': { state: 'OK', value: '' + memTotal },
    'disk/percent': { state: diskPercent > 0.9 ? 'WARNING' : 'OK', value: '' + diskPercent },
    'disk/used': { state: 'OK', value: '' + diskUsed },
    'disk/total': { state: 'OK', value: '' + diskTotal },
    uptime: { state: 'OK', value: '' + uptimeSeconds }
  }

  // Structured data
  var data = {
    cpu: { percent: cpuPercent },
    load: { '1m': load1, '5m': load5, '15m': load15 },
    memory: { used: memUsed, total: memTotal, percent: memPercent },
    disk: { used: diskUsed, total: diskTotal, percent: diskPercent },
    uptime: uptimeSeconds
  }

  var schema = {
    name: 'Host Metrics',
    fields: {
      'cpu.percent': { type: 'percent', label: 'CPU' },
      'load.1m': { type: 'decimal', label: 'Load 1m' },
      'load.5m': { type: 'decimal', label: 'Load 5m' },
      'load.15m': { type: 'decimal', label: 'Load 15m' },
      'memory.used': { type: 'bytes', label: 'Memory Used' },
      'memory.total': { type: 'bytes', label: 'Memory Total' },
      'memory.percent': { type: 'percent', label: 'Memory %' },
      'disk.used': { type: 'bytes', label: 'Disk Used' },
      'disk.total': { type: 'bytes', label: 'Disk Total' },
      'disk.percent': { type: 'percent', label: 'Disk %' },
      'uptime': { type: 'duration', label: 'Uptime' }
    }
  }

  var worst = 'OK'
  if (cpuPercent > 0.9 || memPercent > 0.9 || diskPercent > 0.9) worst = 'WARNING'

  var message = 'Disk ' + Math.round(diskPercent * 100) + '%, CPU ' + Math.round(cpuPercent * 100) + '%, Memory ' + Math.round(memPercent * 100) + '%'

  return {
    state: worst,
    message: message,
    streamValues: sv,
    data: data,
    schema: schema
  }
}
