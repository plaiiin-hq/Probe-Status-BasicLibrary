// A group node's NAME is its identity: history is keyed by the full path, so putting a live
// count in the name forks a fresh history series every time that count changes. Doing so had
// produced four generations of "Docker Labels (N containers)" and three of "HTTP Routers (N)"
// -- 399 orphaned series, and a chart that could never show more than the period since the
// last router was added. The count is redundant anyway: the children are right there.
function check(ctx) {
  var sock = ctx.params.docker_socket || '/var/run/docker.sock'
  var traefikApi = ctx.params.url || ''

  var services = []
  var worstState = 'OK'
  var sv = {}
  var data = {}

  // ctx.http.get THROWS when no connection can be made (a refused port, a name that does not
  // resolve), and that exception often carries no message. Left uncaught it ended the whole check
  // as "PolyglotException: null". An address that does not answer is something to report.
  function tryGet(url) {
    try {
      return ctx.http.get(url)
    } catch (e) {
      var why = (e && e.message) ? String(e.message) : String(e)
      return { ok: false, status: 0, body: '', elapsed: 0, error: why.replace(/^java\.(net|io|nio)\./, '') || 'no connection' }
    }
  }

  function whyNot(res) {
    return res.error ? res.error : 'HTTP ' + res.status
  }

  // Set when a Traefik container is there but its API is not: the check goes on with what the
  // Docker socket tells it, and the message says what is missing.
  var apiProblem = ''

  function worse(current, candidate) {
    var rank = { OK: 0, WARNING: 1, ERROR: 2 }
    return (rank[candidate] || 0) > (rank[current] || 0) ? candidate : current
  }

  // ── 1. Discover Traefik container + all containers with traefik labels ──

  var traefikContainer = null
  var labelledContainers = []
  var containersRes = ctx.socket.http(sock, '/containers/json?all=true')
  if (containersRes.ok) {
    var allContainers = JSON.parse(containersRes.body)
    for (var i = 0; i < allContainers.length; i++) {
      var c = allContainers[i]
      var name = (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, '') : c.Id.substring(0, 12)

      // Find Traefik itself by image name
      if (!traefikContainer && c.Image && c.Image.indexOf('traefik') !== -1 && c.State === 'running') {
        traefikContainer = c
        traefikContainer._name = name
      }

      // Collect containers with traefik.* labels
      if (c.Labels) {
        var traefikLabels = {}
        var hasTraefikLabels = false
        for (var key in c.Labels) {
          if (key.indexOf('traefik.') === 0) {
            traefikLabels[key] = c.Labels[key]
            hasTraefikLabels = true
          }
        }
        if (hasTraefikLabels) {
          labelledContainers.push({
            name: name,
            id: c.Id,
            image: c.Image || '',
            state: c.State || 'unknown',
            labels: traefikLabels
          })
        }
      }
    }
  }

  // Auto-detect Traefik API URL if not configured
  if (!traefikApi && traefikContainer) {
    // Try common internal Docker network names
    var tryUrls = ['http://' + traefikContainer._name + ':8080/api']
    if (traefikContainer._name !== 'traefik') tryUrls.push('http://traefik:8080/api')
    tryUrls.push('http://localhost:8080/api')
    for (var u = 0; u < tryUrls.length; u++) {
      var probe = tryGet(tryUrls[u] + '/overview')
      if (probe.ok) { traefikApi = tryUrls[u]; break }
    }
    if (!traefikApi) {
      apiProblem = 'API not reachable at ' + tryUrls.join(' or ') +
        ', so routers and services are not checked: set the url parameter to where the API answers'
    }
  }

  // ── 2. Traefik API: full rawdata ──

  var rawdata = null
  var overview = null
  if (traefikApi) {
    var rawRes = tryGet(traefikApi + '/rawdata')
    if (rawRes.ok) {
      try { rawdata = JSON.parse(rawRes.body) } catch (e) { /* ignore */ }
    } else if (ctx.params.url) {
      // An address somebody configured and that does not answer is an error of its own.
      return {
        state: 'ERROR',
        message: 'Traefik API at ' + traefikApi + ' not reachable: ' + whyNot(rawRes),
        responseMs: rawRes.elapsed || 0
      }
    } else {
      apiProblem = 'API at ' + traefikApi + ' stopped answering (' + whyNot(rawRes) + '), so routers and services are not checked'
    }
    var ovRes = tryGet(traefikApi + '/overview')
    if (ovRes.ok) {
      try { overview = JSON.parse(ovRes.body) } catch (e) { /* ignore */ }
    }
    sv.responseMs = { state: 'OK', value: '' + (rawRes.elapsed || 0) }
  }

  if (!rawdata && !traefikContainer) {
    return {
      state: 'ERROR',
      message: 'No Traefik container found and no API URL configured',
      responseMs: 0
    }
  }

  // ── 3. HTTP Routers ──

  if (rawdata && rawdata.routers) {
    var routerProbes = []
    var routerEntries = Object.entries(rawdata.routers)
    var routerErrors = 0
    var routerWarnings = 0

    routerEntries.forEach(function(e) {
      var rName = e[0].replace(/@docker$/, '').replace(/@file$/, '')
      var r = e[1]
      var state = 'OK'
      var msg = r.rule || ''

      if (r.status === 'disabled' || r.status === 'error') {
        state = 'ERROR'
        routerErrors++
      } else if (r.status === 'warning') {
        state = 'WARNING'
        routerWarnings++
      }

      if (r.error && r.error.length > 0) {
        msg += ' — ' + r.error.join('; ')
        if (state === 'OK') { state = 'WARNING'; routerWarnings++ }
      }

      if (r.tls) msg += ' [TLS]'
      if (r.entryPoints) msg += ' (' + r.entryPoints.join(', ') + ')'

      worstState = worse(worstState, state)
      routerProbes.push({ name: rName, status: state, message: msg })
    })

    services.push({ name: 'HTTP Routers', probes: routerProbes })
    sv['http/routers'] = { state: routerErrors > 0 ? 'ERROR' : 'OK', value: '' + routerEntries.length }
    sv['http/routerErrors'] = { state: routerErrors > 0 ? 'ERROR' : 'OK', value: '' + routerErrors }
  }

  // ── 4. HTTP Services ──

  if (rawdata && rawdata.services) {
    var serviceProbes = []
    var serviceEntries = Object.entries(rawdata.services)

    serviceEntries.forEach(function(e) {
      var sName = e[0].replace(/@docker$/, '').replace(/@file$/, '')
      var s = e[1]
      var state = 'OK'
      var msg = s.type || 'unknown'

      if (s.status === 'disabled' || s.status === 'error') {
        state = 'ERROR'
      } else if (s.status === 'warning') {
        state = 'WARNING'
      }

      // Backend health details
      if (s.serverStatus) {
        var up = 0, down = 0
        for (var addr in s.serverStatus) {
          if (s.serverStatus[addr] === 'UP') up++
          else down++
        }
        var total = up + down
        msg += ', ' + up + '/' + total + ' backends UP'
        if (down > 0) {
          state = worse(state, 'WARNING')
          if (up === 0) state = 'ERROR'
        }
      } else if (s.loadBalancer && s.loadBalancer.servers) {
        msg += ', ' + s.loadBalancer.servers.length + ' backend(s)'
      }

      if (s.error && s.error.length > 0) {
        msg += ' — ' + s.error.join('; ')
        state = worse(state, 'WARNING')
      }

      worstState = worse(worstState, state)
      serviceProbes.push({ name: sName, status: state, message: msg })
    })

    services.push({ name: 'HTTP Services', probes: serviceProbes })
    sv['http/services'] = { state: 'OK', value: '' + serviceEntries.length }
  }

  // ── 5. Middlewares ──

  if (rawdata && rawdata.middlewares) {
    var mwProbes = []
    var mwEntries = Object.entries(rawdata.middlewares)

    mwEntries.forEach(function(e) {
      var mName = e[0].replace(/@docker$/, '').replace(/@file$/, '')
      var m = e[1]
      var state = 'OK'
      var msg = m.type || 'unknown'

      if (m.status === 'disabled' || m.status === 'error') { state = 'ERROR' }
      else if (m.status === 'warning') { state = 'WARNING' }
      if (m.error && m.error.length > 0) {
        msg += ' — ' + m.error.join('; ')
        state = worse(state, 'WARNING')
      }

      worstState = worse(worstState, state)
      mwProbes.push({ name: mName, status: state, message: msg })
    })

    if (mwProbes.length > 0) {
      services.push({ name: 'Middlewares', probes: mwProbes })
    }
  }

  // ── 6. TCP Routers + Services ──

  var tcpCount = 0
  if (rawdata && rawdata.tcpRouters) {
    var tcpProbes = []
    var tcpEntries = Object.entries(rawdata.tcpRouters)
    tcpCount += tcpEntries.length

    tcpEntries.forEach(function(e) {
      var tName = e[0].replace(/@docker$/, '').replace(/@file$/, '')
      var t = e[1]
      var state = t.status === 'enabled' ? 'OK' : 'ERROR'
      var msg = t.rule || 'HostSNI(*)'
      if (t.tls) msg += ' [TLS]'
      worstState = worse(worstState, state)
      tcpProbes.push({ name: tName, status: state, message: msg })
    })

    if (tcpProbes.length > 0) {
      services.push({ name: 'TCP Routers', probes: tcpProbes })
    }
  }

  if (rawdata && rawdata.tcpServices) {
    var tcpSvcProbes = []
    var tcpSvcEntries = Object.entries(rawdata.tcpServices)

    tcpSvcEntries.forEach(function(e) {
      var tName = e[0].replace(/@docker$/, '').replace(/@file$/, '')
      var t = e[1]
      var state = t.status === 'enabled' ? 'OK' : 'ERROR'
      worstState = worse(worstState, state)
      tcpSvcProbes.push({ name: tName, status: state, message: t.type || '' })
    })

    if (tcpSvcProbes.length > 0) {
      services.push({ name: 'TCP Services', probes: tcpSvcProbes })
    }
  }

  // ── 7. UDP ──

  if (rawdata && rawdata.udpRouters) {
    var udpProbes = []
    var udpEntries = Object.entries(rawdata.udpRouters)
    udpEntries.forEach(function(e) {
      var uName = e[0].replace(/@docker$/, '').replace(/@file$/, '')
      var u = e[1]
      udpProbes.push({ name: uName, status: u.status === 'enabled' ? 'OK' : 'ERROR', message: '' })
    })
    if (udpProbes.length > 0) {
      services.push({ name: 'UDP', probes: udpProbes })
    }
  }

  // ── 8. Docker Labels (Traefik configuration per container) ──

  if (labelledContainers.length > 0) {
    var labelProbes = []
    var knownPatterns = [
      /^traefik\.enable$/,
      /^traefik\.(http|tcp|udp)\.routers\..+\.(rule|entrypoints|service|tls|tls\.certresolver|tls\.domains|tls\.options|middlewares|priority)$/,
      /^traefik\.(http|tcp|udp)\.services\..+\.(loadbalancer|weighted|mirroring|failover)/,
      /^traefik\.(http|tcp|udp)\.middlewares\..+\./,
      /^traefik\.docker\.network$/,
      /^traefik\.constraint/
    ]

    // Build set of API-known router names for cross-reference
    var apiRouterNames = {}
    if (rawdata && rawdata.routers) {
      Object.keys(rawdata.routers).forEach(function(k) {
        apiRouterNames[k.replace(/@docker$/, '').replace(/@file$/, '')] = true
      })
    }

    labelledContainers.forEach(function(lc) {
      var cState = lc.state === 'running' ? 'OK' : 'WARNING'
      var labelKeys = Object.keys(lc.labels)
      var issues = []

      // Check for unrecognized labels (potential typos)
      labelKeys.forEach(function(key) {
        var recognized = false
        for (var p = 0; p < knownPatterns.length; p++) {
          if (knownPatterns[p].test(key)) { recognized = true; break }
        }
        if (!recognized && key !== 'traefik.enable') {
          // Not a fatal issue, but worth flagging
        }
      })

      // Check: enabled but no router rule?
      // Declaring shared middlewares or services via labels is a legitimate reason to set
      // traefik.enable=true on a container that routes nothing of its own -- Traefik ignores a
      // container's labels entirely unless it is enabled. Traefik itself does exactly this on
      // a typical install (http-redirect + remove-server-header), so requiring a router rule
      // flagged a correct config as a warning. Only complain when the container contributes
      // nothing at all.
      var hasEnable = lc.labels['traefik.enable'] === 'true'
      var hasRouter = labelKeys.some(function(k) { return /traefik\.(http|tcp)\.routers\..+\.rule/.test(k) })
      var declaresConfig = labelKeys.some(function(k) {
        return /^traefik\.(http|tcp|udp)\.(middlewares|services)\./.test(k)
      })
      if (hasEnable && !hasRouter && !declaresConfig) {
        issues.push('enabled but no router rule')
        cState = worse(cState, 'WARNING')
      }

      // Cross-reference: check if label-defined routers appear in API
      labelKeys.forEach(function(key) {
        var routerMatch = key.match(/^traefik\.http\.routers\.([^.]+)\.rule$/)
        if (routerMatch) {
          var routerName = routerMatch[1]
          if (rawdata && !apiRouterNames[routerName]) {
            if (lc.state === 'running') {
              issues.push(routerName + ' defined in labels but missing from API')
              cState = worse(cState, 'ERROR')
            }
          }
        }
      })

      // Build label summary as message
      var labelSummary = labelKeys.map(function(k) {
        var short = k.replace(/^traefik\./, '')
        var val = lc.labels[k]
        return short + '=' + (val.length > 60 ? val.substring(0, 57) + '...' : val)
      }).join(' | ')

      if (issues.length > 0) {
        labelSummary = issues.join('; ') + ' — ' + labelSummary
      }

      worstState = worse(worstState, cState)
      labelProbes.push({ name: lc.name, status: cState, message: labelSummary })
    })

    services.push({ name: 'Docker Labels', probes: labelProbes })
  }

  // ── 9. Recent Access Logs (best-effort from Traefik container logs) ──
  //    Parsed entries are also collected in accessEntries[] for merging
  //    into the route tree stream values (section 11).

  var accessEntries = []

  if (traefikContainer) {
    var logProbes = []
    try {
      var logRes = ctx.socket.http(sock, '/containers/' + traefikContainer.Id + '/logs?stdout=1&tail=25&timestamps=1')
      if (logRes.ok && logRes.body) {
        var logBody = logRes.body
        // Docker multiplexed stream: 8-byte header per frame then payload
        // Strip non-printable frame headers and extract readable lines
        var lines = logBody.split('\n')
        var accessLines = []
        for (var li = 0; li < lines.length; li++) {
          var line = lines[li]
          if (!line || line.length < 10) continue
          // Strip Docker frame header (first 8 bytes are binary)
          // Check if line starts with control chars (stream type byte)
          var cleaned = line
          if (line.charCodeAt(0) <= 2 && line.length > 8) {
            cleaned = line.substring(8)
          }
          // Filter for access log lines (contain HTTP method or status code patterns)
          if (/\s(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s/.test(cleaned) ||
              /"\s\d{3}\s/.test(cleaned) ||
              /HTTP\/[12]/.test(cleaned)) {
            accessLines.push(cleaned.trim())
          }
        }

        // Take last 20 access log entries
        var recent = accessLines.slice(-20)
        for (var ri = 0; ri < recent.length; ri++) {
          var entry = recent[ri]
          // Try to extract method, path, status from common log formats
          var parts = entry.match(/"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+(\S+)\s+HTTP\/[12][^"]*"\s+(\d{3})/)
          var name = ''
          var status = 'OK'
          var msg = entry

          if (parts) {
            var method = parts[1]
            var path = parts[2]
            var code = parseInt(parts[3])
            name = method + ' ' + (path.length > 50 ? path.substring(0, 47) + '...' : path)
            status = code >= 500 ? 'ERROR' : (code >= 400 ? 'WARNING' : 'OK')
            msg = code + ' — ' + entry.substring(0, 120)

            accessEntries.push({ method: method, path: path, code: code, state: status })
          } else {
            name = 'Request ' + (ri + 1)
            msg = entry.substring(0, 120)
          }

          logProbes.push({ name: name, status: status, message: msg })
        }

        if (logProbes.length > 0) {
          services.push({ name: 'Recent Requests', probes: logProbes })
        } else {
          services.push({ name: 'Recent Requests', probes: [
            { name: 'Access Log', status: 'OK', message: 'No HTTP access log entries found in container stdout — enable accessLog in Traefik config' }
          ]})
        }
      }
    } catch (e) {
      // Log access is best-effort
      services.push({ name: 'Recent Requests', probes: [
        { name: 'Access Log', status: 'OK', message: 'Could not read container logs: ' + e.message }
      ]})
    }
  }

  // ── 10. Entrypoints from overview ──

  if (overview && overview.entryPoints) {
    var epProbes = []
    for (var epName in overview.entryPoints) {
      var ep = overview.entryPoints[epName]
      var epMsg = ep.address || ''
      epProbes.push({ name: epName, status: 'OK', message: epMsg })
    }
    if (epProbes.length > 0) {
      services.push({ name: 'Entrypoints', probes: epProbes })
    }
  }

  // ── Stream values ──

  if (overview && overview.http) {
    var http = overview.http
    if (http.routers) {
      sv['http/routers'] = sv['http/routers'] || { state: 'OK', value: '' + (http.routers.total || 0) }
      var totalErrors = (http.routers.errors || 0) + (http.routers.warnings || 0)
      if (totalErrors > 0) sv['http/errors'] = { state: 'WARNING', value: '' + totalErrors }
    }
    if (http.services) {
      sv['http/services'] = sv['http/services'] || { state: 'OK', value: '' + (http.services.total || 0) }
    }
    if (http.middlewares) {
      sv['http/middlewares'] = { state: 'OK', value: '' + (http.middlewares.total || 0) }
    }
  }
  sv['containers'] = { state: 'OK', value: '' + labelledContainers.length }

  // ── 11. Routing tree as hierarchical stream value paths ──
  //
  // Each leaf path encodes a full route through the system:
  //   http/{entrypoint}/{router}/{middlewares}/{service}/{backend}
  //   tcp/{entrypoint}/{router}/{service}/{backend}
  //   udp/{entrypoint}/{router}/{service}
  //
  // Backends get value '1' (UP) or '0' (DOWN) for health sparklines.
  // Middlewares joined with '+' when chained; 'direct' when none.

  if (rawdata) {
    var clean = function(n) { return n.replace(/@docker$/, '').replace(/@file$/, '') }

    // Middleware state lookup
    var mwStates = {}
    if (rawdata.middlewares) {
      Object.entries(rawdata.middlewares).forEach(function(e) {
        var m = e[1]
        mwStates[clean(e[0])] = (m.status === 'disabled' || m.status === 'error') ? 'ERROR' :
                                 (m.status === 'warning') ? 'WARNING' : 'OK'
      })
    }

    // HTTP routing tree
    if (rawdata.routers) {
      Object.entries(rawdata.routers).forEach(function(e) {
        var routerName = clean(e[0])
        var r = e[1]
        var eps = r.entryPoints || ['default']
        var svcRef = r.service ? clean(r.service) : null
        var mws = (r.middlewares || []).map(clean)
        var mwSegment = mws.length > 0 ? mws.join('+') : 'direct'

        var rState = (r.status === 'disabled' || r.status === 'error') ? 'ERROR' :
                     (r.status === 'warning') ? 'WARNING' : 'OK'

        // Worst state across middleware chain
        var mwState = 'OK'
        mws.forEach(function(mw) { if (mwStates[mw]) mwState = worse(mwState, mwStates[mw]) })

        eps.forEach(function(ep) {
          var base = 'http/' + ep + '/' + routerName + '/' + mwSegment

          if (!svcRef) {
            // Terminates at middleware (e.g. redirect)
            sv[base] = { state: worse(rState, mwState), value: r.rule || '' }
            return
          }

          // Resolve service and its backends
          var svc = rawdata.services[r.service] || rawdata.services[svcRef + '@docker'] || rawdata.services[svcRef] || null
          var hasBackends = false

          if (svc && svc.serverStatus) {
            for (var addr in svc.serverStatus) {
              var host = addr.replace(/^https?:\/\//, '')
              var up = svc.serverStatus[addr] === 'UP'
              sv[base + '/' + svcRef + '/' + host] = { state: up ? 'OK' : 'ERROR', value: up ? '1' : '0' }
              hasBackends = true
            }
          } else if (svc && svc.loadBalancer && svc.loadBalancer.servers) {
            svc.loadBalancer.servers.forEach(function(s) {
              var host = (s.url || s.address || '').replace(/^https?:\/\//, '')
              if (host) {
                sv[base + '/' + svcRef + '/' + host] = { state: 'OK', value: '1' }
                hasBackends = true
              }
            })
          }

          if (!hasBackends) {
            sv[base + '/' + svcRef] = { state: rState, value: '' }
          }
        })
      })
    }

    // TCP routing tree
    if (rawdata.tcpRouters) {
      Object.entries(rawdata.tcpRouters).forEach(function(e) {
        var routerName = clean(e[0])
        var t = e[1]
        var svcRef = t.service ? clean(t.service) : null
        var tState = t.status === 'enabled' ? 'OK' : 'ERROR'
        var eps = t.entryPoints || ['default']

        eps.forEach(function(ep) {
          if (!svcRef) { sv['tcp/' + ep + '/' + routerName] = { state: tState, value: '' }; return }

          var svc = rawdata.tcpServices ? (rawdata.tcpServices[t.service] || rawdata.tcpServices[svcRef + '@docker'] || rawdata.tcpServices[svcRef]) : null
          var hasBackends = false

          if (svc && svc.loadBalancer && svc.loadBalancer.servers) {
            svc.loadBalancer.servers.forEach(function(s) {
              var host = (s.address || '').replace(/^https?:\/\//, '')
              if (host) {
                sv['tcp/' + ep + '/' + routerName + '/' + svcRef + '/' + host] = { state: tState, value: '1' }
                hasBackends = true
              }
            })
          }

          if (!hasBackends) {
            sv['tcp/' + ep + '/' + routerName + '/' + svcRef] = { state: tState, value: '' }
          }
        })
      })
    }

    // UDP routing tree
    if (rawdata.udpRouters) {
      Object.entries(rawdata.udpRouters).forEach(function(e) {
        var routerName = clean(e[0])
        var u = e[1]
        var svcRef = u.service ? clean(u.service) : null
        var uState = u.status === 'enabled' ? 'OK' : 'ERROR'
        ;(u.entryPoints || ['default']).forEach(function(ep) {
          var path = 'udp/' + ep + '/' + routerName
          if (svcRef) path += '/' + svcRef
          sv[path] = { state: uState, value: '' }
        })
      })
    }

    // ── Merge access log entries into route tree ──
    //
    // Match each request to a router via PathPrefix/Path rules, then
    // append it as a child of the matching route leaf:
    //   http/ep/router/mw/svc/backend/{code} {method} {path}
    //
    // Unmatched entries go under access/{code} {method} {path}.

    if (accessEntries.length > 0 && rawdata && rawdata.routers) {
      // Build route matchers: [{prefix, routerName, rule, router}] sorted longest-first
      var matchers = []
      Object.entries(rawdata.routers).forEach(function(e) {
        var rName = clean(e[0])
        var r = e[1]
        var rule = r.rule || ''
        var pp = rule.match(/PathPrefix\(`([^`]+)`\)/)
        var pa = rule.match(/Path\(`([^`]+)`\)/)
        var prefix = pp ? pp[1] : (pa ? pa[1] : null)
        if (prefix) {
          matchers.push({ prefix: prefix, routerName: rName, router: r })
        }
      })
      matchers.sort(function(a, b) { return b.prefix.length - a.prefix.length })

      // Find all route-tree leaf keys for quick lookup
      var leafKeys = {}
      for (var key in sv) {
        if (key.indexOf('http/') === 0) leafKeys[key] = true
      }

      accessEntries.forEach(function(ae) {
        var label = ae.code + ' ' + ae.method + ' ' + ae.path
        var matched = false

        // Try to match by path prefix
        for (var mi = 0; mi < matchers.length; mi++) {
          var m = matchers[mi]
          if (ae.path.indexOf(m.prefix) !== 0 && m.prefix !== '/') continue
          if (m.prefix === '/' && matchers.length > 1 && mi < matchers.length - 1) continue // skip catch-all if more specific exists

          // Find any existing leaf key that contains this router name
          for (var lk in leafKeys) {
            if (lk.indexOf('/' + m.routerName + '/') !== -1) {
              sv[lk + '/' + label] = { state: ae.state, value: '' + ae.code }
              matched = true
              break
            }
          }
          if (matched) break
        }

        if (!matched) {
          sv['access/' + label] = { state: ae.state, value: '' + ae.code }
        }
      })
    }
  }

  // ── Structured data for detail view ──

  data.traefikContainer = traefikContainer ? {
    name: traefikContainer._name,
    image: traefikContainer.Image,
    state: traefikContainer.State,
    status: traefikContainer.Status
  } : null
  data.labelledContainers = labelledContainers
  if (rawdata) {
    data.routerCount = rawdata.routers ? Object.keys(rawdata.routers).length : 0
    data.serviceCount = rawdata.services ? Object.keys(rawdata.services).length : 0
    data.middlewareCount = rawdata.middlewares ? Object.keys(rawdata.middlewares).length : 0
  }

  // ── Summary message ──

  var parts = []
  if (rawdata && rawdata.routers) parts.push(Object.keys(rawdata.routers).length + ' routers')
  if (rawdata && rawdata.services) parts.push(Object.keys(rawdata.services).length + ' services')
  if (labelledContainers.length > 0) parts.push(labelledContainers.length + ' labelled containers')
  var message = parts.join(', ') || 'Traefik discovered'
  if (apiProblem) {
    message += ' — ' + apiProblem
    data.apiProblem = apiProblem
  }

  return {
    state: worstState,
    message: message,
    responseMs: (sv.responseMs ? parseInt(sv.responseMs.value) : 0),
    streamValues: sv,
    data: data,
    schema: {
      name: 'Traefik',
      fields: {
        'http/routers': { type: 'int', label: 'HTTP Routers' },
        'http/services': { type: 'int', label: 'HTTP Services' },
        'http/middlewares': { type: 'int', label: 'Middlewares' },
        'http/errors': { type: 'int', label: 'Errors' },
        'containers': { type: 'int', label: 'Labelled Containers' }
      }
    },
    scriptResult: { services: services }
  }
}
