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

// A running container that Docker itself restarted this recently reads WARNING. A crash loop
// whose container runs for a while between two crashes is "running" on most looks; its restart
// count and start time are what give it away. A start by hand (docker start, docker restart, a
// deploy) sets the restart count back to 0, so it does not warn. Tried on Docker 29.7.
var RECENT_RESTART_SECONDS = 120

var STATE_RANK = { OK: 0, WARNING: 1, ERROR: 2 }

function worseState(a, b) {
  return (STATE_RANK[b] || 0) > (STATE_RANK[a] || 0) ? b : a
}

// Docker writes nanoseconds (2026-12-19T17:10:33.200219382Z) and 0001-01-01 for "never".
// NaN when there is no time to read.
function dockerTimeMs(text) {
  if (!text || ('' + text).indexOf('0001-01-01') === 0) return NaN
  return Date.parse(('' + text).replace(/\.(\d{3})\d*/, '.$1'))
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function utcMinute(ms) {
  var d = new Date(ms)
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) +
    ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ' UTC'
}

// What /containers/<id>/json knows and the container list does not: the restart policy, the
// exit code, how often Docker restarted the container and when it started and finished.
// A call that fails is handed back as { ok: false, error }, for the caller to report.
function inspectContainer(ctx, sock, id) {
  var res = ctx.socket.http(sock, '/containers/' + id + '/json')
  // 404: the container was removed after the list was read (docker run --rm, a job that ended).
  if (!res.ok && res.status === 404) return { ok: false, gone: true }
  if (!res.ok) return { ok: false, error: res.message || 'HTTP ' + res.status }
  var j
  try {
    j = JSON.parse(res.body)
  } catch (e) {
    return { ok: false, error: 'unreadable answer: ' + e.message }
  }
  if (!j || !j.HostConfig || !j.HostConfig.RestartPolicy) {
    return { ok: false, error: 'the answer holds no restart policy' }
  }
  var st = j.State || {}
  return {
    ok: true,
    policy: j.HostConfig.RestartPolicy.Name || 'no',
    exitCode: st.ExitCode,
    restartCount: j.RestartCount || 0,
    startedAt: st.StartedAt,
    finishedAt: st.FinishedAt
  }
}

// The state one container reads as, and the words for it.
//   down      Docker is supposed to keep it up and it is not up: always ERROR
//   unread    not running, and its restart policy could not be read: WARNING at least
//   restarted running, and Docker restarted it moments ago: WARNING
//   quiet     not running and nothing says it should be: stopped_state decides, as before
function judgeContainer(c, info, stoppedState, nowMs) {
  var state = c.State || 'unknown'
  var status = c.Status || ''

  if (state === 'running') {
    if (!info.ok) {
      return { state: 'WARNING', message: status + ', its restart count could not be read (' + info.error + ')', unread: true }
    }
    if (info.restartCount > 0) {
      var startedMs = dockerTimeMs(info.startedAt)
      if (isNaN(startedMs)) {
        return { state: 'WARNING', message: 'restarted by Docker (restart ' + info.restartCount + '), its start time could not be read', restarted: true }
      }
      var age = Math.max(0, Math.round((nowMs - startedMs) / 1000))
      if (age <= RECENT_RESTART_SECONDS) {
        return { state: 'WARNING', message: 'restarted by Docker ' + age + ' s ago (restart ' + info.restartCount + ')', restarted: true }
      }
    }
    return { state: 'OK', message: status }
  }

  // Never started, or being deleted on purpose: no restart policy applies to either.
  if (state === 'created' || state === 'removing') {
    return { state: stoppedState, message: status, quiet: true }
  }

  // Docker only shows these two for a container it could not keep up, whatever its policy.
  var failed = state === 'restarting' || state === 'dead'

  if (!info.ok) {
    var unreadMessage = state + ', its restart policy could not be read (' + info.error + ')'
    if (failed) return { state: 'ERROR', message: unreadMessage, down: true }
    return { state: worseState('WARNING', stoppedState), message: unreadMessage, unread: true }
  }

  var shouldBeUp = failed || info.policy === 'always' || info.policy === 'unless-stopped' ||
    (info.policy === 'on-failure' && info.exitCode !== 0)
  if (!shouldBeUp) return { state: stoppedState, message: status, quiet: true }

  var why = state + ' (restart policy ' + info.policy + ')'
  if (typeof info.exitCode === 'number' && state !== 'paused') why += ', exit code ' + info.exitCode
  if (info.restartCount > 0) why += ', ' + info.restartCount + (info.restartCount === 1 ? ' restart' : ' restarts')
  var finishedMs = dockerTimeMs(info.finishedAt)
  if (!failed && !isNaN(finishedMs)) why += ', since ' + utcMinute(finishedMs)
  return { state: 'ERROR', message: why, down: true }
}

function nameList(names, limit) {
  if (names.length <= limit) return names.join(', ')
  return names.slice(0, limit).join(', ') + ', +' + (names.length - limit) + ' more'
}

function check(ctx) {
  var sock = ctx.params.docker_socket || '/var/run/docker.sock'
  var filter = ctx.params.filter || ''
  var includeStopped = !!ctx.params.include_stopped
  var stoppedState = (ctx.params.stopped_state || 'ignore').toUpperCase()
  if (stoppedState === 'IGNORE') stoppedState = 'OK'

  // Always list every container: one that should be up and is not must be seen even when
  // include_stopped is off. That switch only hides the ones nothing is supposed to keep up.
  var res = ctx.socket.http(sock, '/containers/json?all=true')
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

  // Judge each container. The list has no restart policy, exit code or restart count, so
  // each one is inspected (a few milliseconds per container), except those no policy applies to.
  var nowMs = Date.now()
  var verdicts = {}
  var gone = {}
  containers.forEach(function(c) {
    var needsInspect = c.State !== 'created' && c.State !== 'removing'
    var info = needsInspect ? inspectContainer(ctx, sock, c.Id) : null
    if (info && info.gone) { gone[c.Id] = true; return }
    verdicts[c.Id] = judgeContainer(c, info, stoppedState, nowMs)
  })
  // A container that no longer exists is not reported: it is neither running nor stopped.
  containers = containers.filter(function(c) { return !gone[c.Id] })

  if (!includeStopped) {
    containers = containers.filter(function(c) {
      return c.State === 'running' || !verdicts[c.Id].quiet
    })
  }

  var services = []
  var totalRunning = 0
  var totalStopped = 0
  var totalDown = 0
  var worstState = 'OK'
  var downNames = []
  var unreadNames = []
  var restartedNames = []
  var quietNames = []
  var namedStopped = 0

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
    stopped: { state: totalStopped > 0 ? stoppedState : 'OK', value: '' + totalStopped },
    down: { state: 'OK', value: '0' }
  }

  containers.forEach(function(c) {
    var rawName = (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, '') : c.Id.substring(0, 12)
    var state = c.State || 'unknown'
    var status = c.Status || ''
    var image = c.Image || ''
    var running = state === 'running'
    var labels = c.Labels || {}
    var verdict = verdicts[c.Id]

    if (running) totalRunning++
    else totalStopped++

    if (verdict.down) { totalDown++; downNames.push(rawName + ' (' + state + ')') }
    else if (verdict.unread) unreadNames.push(rawName)
    else if (verdict.restarted) restartedNames.push(rawName)
    else if (verdict.quiet) quietNames.push(rawName)
    if (!running && !verdict.quiet) namedStopped++

    // Compose stack grouping
    var stack = labels['com.docker.compose.project'] || ''
    var serviceName = labels['com.docker.compose.service'] || rawName
    // Path prefix: stack/service for compose containers, just name for standalone
    var prefix = stack ? stack + '/' + serviceName : rawName

    var probes = []

    // State probe
    probes.push({
      name: 'State',
      status: verdict.state,
      message: verdict.message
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

    worstState = worseState(worstState, verdict.state)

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
    sv[prefix + '/state'] = { state: verdict.state, value: state }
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
  sv.down = { state: totalDown > 0 ? 'ERROR' : 'OK', value: '' + totalDown }

  // Structured data for detail view / JSON export
  var data = {
    summary: { total: containers.length, running: totalRunning, stopped: totalStopped, down: totalDown },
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
      'summary.down': { type: 'int', label: 'Down' },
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

  // What needs a person comes first: the containers that should be up and are not.
  var parts = []
  if (downNames.length > 0) {
    parts.push(downNames.length + ' should be up and ' + (downNames.length === 1 ? 'is' : 'are') + ' not: ' + nameList(downNames, 8))
  }
  if (unreadNames.length > 0) parts.push(unreadNames.length + ' could not be inspected: ' + nameList(unreadNames, 8))
  if (restartedNames.length > 0) parts.push(restartedNames.length + ' restarted by Docker: ' + nameList(restartedNames, 8))
  var counts = totalRunning + ' running'
  if (totalStopped > 0) {
    counts += ', ' + totalStopped + ' stopped'
    if (quietNames.length > 0) counts += ' (' + (namedStopped > 0 ? 'others: ' : '') + quietNames.slice(0, 3).join(', ') + ')'
  }
  parts.push(counts)
  var message = parts.join('; ')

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
