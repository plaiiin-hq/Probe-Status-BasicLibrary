function check(ctx) {
  var res = ctx.http.get(ctx.params.url)
  if (!res.ok) {
    return {
      state: 'ERROR',
      message: 'Nginx status unreachable: HTTP ' + res.status,
      responseMs: res.elapsed
    }
  }

  var body = res.body || ''

  // Parse stub_status format:
  //   Active connections: 43
  //   server accepts handled requests
  //    7368 7368 10993
  //   Reading: 0 Writing: 5 Waiting: 38

  var activeMatch = body.match(/Active connections:\s*(\d+)/)
  var requestsMatch = body.match(/\n\s*(\d+)\s+(\d+)\s+(\d+)/)

  var activeConnections = activeMatch ? parseInt(activeMatch[1]) : 0
  var totalRequests = requestsMatch ? parseInt(requestsMatch[3]) : 0

  if (!activeMatch && !requestsMatch) {
    return {
      state: 'ERROR',
      message: 'Could not parse stub_status output',
      responseMs: res.elapsed
    }
  }

  return {
    state: 'OK',
    message: activeConnections + ' active connections, ' + totalRequests + ' total requests',
    responseMs: res.elapsed,
    streamValues: {
      active_connections: { state: 'OK', value: '' + activeConnections },
      requests_per_sec: { state: 'OK', value: '' + totalRequests }
    }
  }
}
