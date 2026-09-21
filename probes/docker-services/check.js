// `memory_stats.usage` from the Docker API includes reclaimable page cache, so a container
// that has merely READ a lot of data reports near its limit while its real footprint is half
// that -- a monitoring container sat at 98.5% of 1.5 GB on a 45% working set and warned for
// days. `docker stats` subtracts the inactive file cache before it prints a percentage; do
// the same here. Key name differs by cgroup version, hence the fallback chain.
function workingSetBytes(mem) {
  var usage = mem.usage || 0
  var s = mem.stats || {}
  var cache = s.inactive_file
  if (cache === undefined) cache = s.total_inactive_file
  if (cache === undefined) cache = s.cache
  if (cache === undefined) cache = 0
  return usage > cache ? usage - cache : usage
}

function check(ctx) {
  var sock = ctx.params.docker_socket || '/var/run/docker.sock'
  var filter = ctx.params.filter || ''
  var includeStopped = !!ctx.params.include_stopped
  var stoppedState = (ctx.params.stopped_state || 'ignore').toUpperCase()
  if (stoppedState === 'IGNORE') stoppedState = 'OK'

  // List containers (running only by default, all if include_stopped)
  var res = ctx.socket.http(sock, '/containers/json' + (includeStopped ? '?all=true' : ''))
  if (!res.ok) {
    return { state: 'ERROR', message: 'Docker API error: ' + (res.message || 'HTTP ' + res.status) }
  }

  var containers = JSON.parse(res.body)

  // Apply name filter if set
  if (filter) {
    containers = containers.filter(function(c) {
      var name = (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, '') : ''
      return name.indexOf(filter) !== -1
    })
  }

  // Sort by name for stable ordering
  containers.sort(function(a, b) {
    var na = (a.Names && a.Names[0]) ? a.Names[0] : ''
    var nb = (b.Names && b.Names[0]) ? b.Names[0] : ''
    return na.localeCompare(nb)
  })

  var services = []
  var totalRunning = 0
  var totalStopped = 0
  var worstState = 'OK'
  var stoppedNames = []

  // Get stats for all running containers
  var statsCache = {}
  containers.forEach(function(c) {
    if (c.State === 'running') {
      var statsRes = ctx.socket.http(sock, '/containers/' + c.Id + '/stats?stream=false')
      if (statsRes.ok) {
        statsCache[c.Id] = JSON.parse(statsRes.body)
      }
    }
  })

  var sv = {
    containers: { state: 'OK', value: '' + containers.length },
    running: { state: 'OK', value: '' + totalRunning },
    stopped: { state: totalStopped > 0 ? stoppedState : 'OK', value: '' + totalStopped }
  }

  containers.forEach(function(c) {
    var rawName = (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, '') : c.Id.substring(0, 12)
    var state = c.State || 'unknown'
    var status = c.Status || ''
    var image = c.Image || ''
    var running = state === 'running'
    var labels = c.Labels || {}

    if (running) totalRunning++
    else { totalStopped++; stoppedNames.push(rawName) }

    // Compose stack grouping
    var stack = labels['com.docker.compose.project'] || ''
    var serviceName = labels['com.docker.compose.service'] || rawName
    // Path prefix: stack/service for compose containers, just name for standalone
    var prefix = stack ? stack + '/' + serviceName : rawName

    var probes = []

    // State probe
    probes.push({
      name: 'State',
      status: running ? 'OK' : stoppedState,
      message: status
    })

    // Stats-based probes for running containers
    var stats = statsCache[c.Id]
    if (stats) {
      // CPU
      if (stats.cpu_stats && stats.precpu_stats) {
        var cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage
        var systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage
        var cpuCount = stats.cpu_stats.online_cpus || 1
        if (systemDelta > 0) {
          var cpuPercent = (cpuDelta / systemDelta * cpuCount * 100).toFixed(1)
          probes.push({ name: 'CPU', status: 'OK', message: cpuPercent + '%' })
        }
      }
      // Memory
      if (stats.memory_stats && stats.memory_stats.limit > 0) {
        var memUsed = workingSetBytes(stats.memory_stats)
        var memPercent = (memUsed / stats.memory_stats.limit * 100).toFixed(1)
        var memUsedMB = (memUsed / 1048576).toFixed(0)
        var memLimitMB = (stats.memory_stats.limit / 1048576).toFixed(0)
        var memState = parseFloat(memPercent) > 90 ? 'WARNING' : 'OK'
        probes.push({ name: 'Memory', status: memState, message: memUsedMB + ' / ' + memLimitMB + ' MB (' + memPercent + '%)' })
      }
    }

    // Image info
    probes.push({ name: 'Image', status: 'OK', message: image })

    if (!running) {
      var rank = { OK: 0, WARNING: 1, ERROR: 2 }
      if ((rank[stoppedState] || 0) > (rank[worstState] || 0)) worstState = stoppedState
    }

    // Declare available actions using prefix path
    if (running) {
      ctx.action.add(prefix + '/restart')
      ctx.action.add(prefix + '/stop')
    } else {
      ctx.action.add(prefix + '/start')
    }

    // Attach container logs to this tree node — agent already tails docker://<name>
    ctx.log.ref(prefix, 'docker://' + rawName)

    services.push({ name: rawName, probes: probes })

    // Stream values using prefix path (stack/service/metric)
    // value = the enum only ("running"/"exited"/...), not the changing "Up 3h" status string
    sv[prefix + '/state'] = { state: running ? 'OK' : stoppedState, value: state }
    sv[prefix + '/image'] = { state: 'OK', value: image }
    // startedAt = container creation timestamp (ms). Only changes on recreate/restart,
    // so the sparkline stays flat on healthy containers and spikes on restart.
    if (c.Created) sv[prefix + '/startedAt'] = { state: 'OK', value: '' + (c.Created * 1000) }

    if (stats) {
      if (stats.cpu_stats && stats.precpu_stats) {
        var cpuD = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage
        var sysD = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage
        var cores = stats.cpu_stats.online_cpus || 1
        if (sysD > 0) {
          sv[prefix + '/cpu'] = { state: 'OK', value: '' + (cpuD / sysD * cores).toFixed(4) }
        }
      }
      if (stats.memory_stats && stats.memory_stats.limit > 0) {
        var svMemUsed = workingSetBytes(stats.memory_stats)
        sv[prefix + '/memory'] = { state: 'OK', value: '' + (svMemUsed / stats.memory_stats.limit).toFixed(4) }
        sv[prefix + '/memory\\/used'] = { state: 'OK', value: '' + svMemUsed }
        sv[prefix + '/memory\\/limit'] = { state: 'OK', value: '' + stats.memory_stats.limit }
      }
    }
  })

  // Update summary counts
  sv.running = { state: 'OK', value: '' + totalRunning }
  sv.stopped = { state: totalStopped > 0 ? stoppedState : 'OK', value: '' + totalStopped }

  // Structured data for detail view / JSON export
  var data = {
    summary: { total: containers.length, running: totalRunning, stopped: totalStopped },
    containers: containers.map(function(c) {
      var name = (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, '') : c.Id.substring(0, 12)
      var labels = c.Labels || {}
      var entry = {
        id: c.Id,
        name: name,
        stack: labels['com.docker.compose.project'] || '',
        service: labels['com.docker.compose.service'] || name,
        image: c.Image || '',
        state: c.State || 'unknown',
        status: c.Status || '',
        created: c.Created
      }
      if (c.Ports && c.Ports.length > 0) {
        entry.ports = c.Ports.map(function(p) {
          return (p.PublicPort ? p.PublicPort + ':' : '') + p.PrivatePort + '/' + (p.Type || 'tcp')
        }).join(', ')
      }
      var stats = statsCache[c.Id]
      if (stats) {
        if (stats.cpu_stats && stats.precpu_stats) {
          var cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage
          var systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage
          var cpuCount = stats.cpu_stats.online_cpus || 1
          if (systemDelta > 0) entry.cpuPercent = parseFloat((cpuDelta / systemDelta * cpuCount * 100).toFixed(1))
        }
        if (stats.memory_stats) {
          entry.memoryUsed = workingSetBytes(stats.memory_stats)
          entry.memoryLimit = stats.memory_stats.limit || 0
          if (entry.memoryLimit > 0) entry.memoryPercent = parseFloat((entry.memoryUsed / entry.memoryLimit * 100).toFixed(1))
        }
        if (stats.networks) {
          var rx = 0, tx = 0
          for (var iface in stats.networks) { rx += stats.networks[iface].rx_bytes || 0; tx += stats.networks[iface].tx_bytes || 0 }
          entry.networkRx = rx
          entry.networkTx = tx
        }
      }
      return entry
    })
  }

  var schema = {
    name: 'Docker Services',
    fields: {
      'summary.total': { type: 'int', label: 'Total Containers' },
      'summary.running': { type: 'int', label: 'Running' },
      'summary.stopped': { type: 'int', label: 'Stopped' },
      'containers': { type: 'string', label: 'Containers', item: {
        'name': { type: 'container', label: 'Name' },
        'stack': { type: 'string', label: 'Stack' },
        'image': { type: 'string', label: 'Image' },
        'state': { type: 'string', label: 'State' },
        'status': { type: 'string', label: 'Status' },
        'cpuPercent': { type: 'percent', label: 'CPU' },
        'memoryPercent': { type: 'percent', label: 'Memory %' },
        'memoryUsed': { type: 'bytes', label: 'Memory Used' },
        'ports': { type: 'string', label: 'Ports' }
      }}
    }
  }

  var message = totalRunning + ' running'
  if (totalStopped > 0) message += ', ' + totalStopped + ' stopped (' + stoppedNames.slice(0, 3).join(', ') + ')'

  return {
    state: worstState,
    message: message,
    responseMs: res.elapsed,
    streamValues: sv,
    data: data,
    schema: schema,
    scriptResult: { services: services }
  }
}
