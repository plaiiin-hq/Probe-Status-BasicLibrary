function check(ctx) {
  var url = ctx.params.url
  var hostMatch = url.match(/^https?:\/\/([^/:]+)(?::(\d+))?/)
  if (!hostMatch) {
    return { state: 'ERROR', message: 'Invalid URL: ' + url }
  }
  var host = hostMatch[1]
  var port = parseInt(hostMatch[2] || '443', 10)

  // ctx.tls does the handshake in the agent and reports what the server presented. It needs
  // no shell, so it runs on a read-only agent — the openssl version of this probe could only
  // ever answer "requires shell access" on every production agent.
  if (!ctx.tls) {
    return { state: 'UNKNOWN', message: 'This agent predates ctx.tls; update the agent to check certificates' }
  }
  var res = ctx.tls.certificate(host, port)
  if (!res.ok) {
    return { state: 'ERROR', message: 'Could not read the certificate from ' + host + ':' + port + ' (' + res.message + ')' }
  }

  var daysRemaining = res.daysRemaining
  var state = 'OK'
  if (daysRemaining < 7) {
    state = 'ERROR'
  } else if (daysRemaining < 30) {
    state = 'WARNING'
  }

  var message = daysRemaining + ' days remaining'
  if (daysRemaining < 0) {
    message = 'Certificate expired ' + Math.abs(daysRemaining) + ' days ago'
  }

  // A certificate that does not name the host is a misconfiguration the expiry check would
  // otherwise hide behind a green light.
  var names = res.altNames || []
  var covers = names.some(function (n) {
    if (n === host) return true
    if (n.indexOf('*.') === 0) return host.indexOf(n.substring(1)) === host.length - n.length + 1 && host.split('.').length === n.split('.').length
    return false
  })
  if (!covers && names.length > 0) {
    state = 'ERROR'
    message = 'Certificate is for ' + names.join(', ') + ', not ' + host + ' (' + message + ')'
  }

  return {
    state: state,
    message: message,
    streamValues: {
      daysRemaining: { state: state, value: '' + daysRemaining },
      issuer: { state: 'OK', value: res.issuer },
      subject: { state: 'OK', value: res.subject },
      validFrom: { state: 'OK', value: res.notBefore },
      validTo: { state: 'OK', value: res.notAfter }
    }
  }
}
