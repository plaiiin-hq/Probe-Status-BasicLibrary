function check(ctx) {
  var headers = {}
  if (ctx.params.credentials) {
    if (ctx.params.credentials.token) {
      headers['Authorization'] = 'Bearer ' + ctx.params.credentials.token
    } else if (ctx.params.credentials.headerName) {
      headers[ctx.params.credentials.headerName] = ctx.params.credentials.headerValue
    }
  }

  var url = ctx.params.url
  var res = ctx.http.get(url, headers)

  var expect = ctx.params.expect_status || 0
  var ok = expect > 0 ? res.status === expect : res.ok
  var state = ok ? 'OK' : 'ERROR'
  var status = +res.status || 0
  var contentLength = (res.body && res.body.length) || 0

  return {
    state: state,
    message: 'HTTP ' + res.status,
    responseMs: res.elapsed,
    streamValues: {
      '':            { state: state, value: '' + res.elapsed },   // primary — drives inline sparkline on probe row
      responseMs:    { state: state, value: '' + res.elapsed },
      statusCode:    { state: state, value: '' + status },
      contentLength: { state: 'OK', value: '' + contentLength },
      up:            { state: state, value: ok ? '1' : '0' }
    }
  }
}
