function check(ctx) {
  var domain = ctx.params.domain
  var expectedIp = ctx.params.expected_ip || ''

  var start = Date.now()

  // Try dig first, fall back to nslookup
  var res = ctx.shell.run('dig +short ' + domain + ' A 2>/dev/null')
  if (!res.ok || !res.stdout.trim()) {
    res = ctx.shell.run('nslookup ' + domain + ' 2>/dev/null')
  }

  var elapsed = Date.now() - start

  if (!res.ok || !res.stdout.trim()) {
    return {
      state: 'ERROR',
      message: 'DNS resolution failed for ' + domain,
      responseMs: elapsed,
      streamValues: {
        resolved_ips: { state: 'ERROR', value: 'none' },
        responseMs: { state: 'OK', value: '' + elapsed }
      }
    }
  }

  // Parse resolved IPs — dig +short returns one IP per line
  var lines = res.stdout.trim().split('\n')
  var ips = []
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    // Match IPv4 or IPv6 addresses
    if (line.match(/^[\d.]+$/) || line.match(/^[0-9a-fA-F:]+$/)) {
      ips.push(line)
    }
  }

  // If dig didn't work, try parsing nslookup output
  if (ips.length === 0) {
    var addrMatches = res.stdout.match(/Address:\s*([\d.]+)/g)
    if (addrMatches) {
      for (var j = 0; j < addrMatches.length; j++) {
        var ip = addrMatches[j].replace(/Address:\s*/, '')
        // Skip the DNS server address (first one in nslookup)
        if (j > 0) ips.push(ip)
      }
    }
  }

  if (ips.length === 0) {
    return {
      state: 'ERROR',
      message: 'No IPs resolved for ' + domain,
      responseMs: elapsed,
      streamValues: {
        resolved_ips: { state: 'ERROR', value: 'none' },
        responseMs: { state: 'OK', value: '' + elapsed }
      }
    }
  }

  var resolvedStr = ips.join(', ')

  // Check expected IP if provided
  var state = 'OK'
  var message = domain + ' -> ' + resolvedStr
  if (expectedIp) {
    var found = false
    for (var k = 0; k < ips.length; k++) {
      if (ips[k] === expectedIp) { found = true; break }
    }
    if (!found) {
      state = 'ERROR'
      message = 'Expected ' + expectedIp + ' but got ' + resolvedStr
    }
  }

  return {
    state: state,
    message: message,
    responseMs: elapsed,
    streamValues: {
      resolved_ips: { state: state, value: resolvedStr },
      responseMs: { state: 'OK', value: '' + elapsed }
    }
  }
}
