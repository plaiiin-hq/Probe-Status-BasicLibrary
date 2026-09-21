function check(ctx) {
  var res = ctx.http.get(ctx.params.url)
  if (!res.ok) {
    return { state: 'ERROR', message: 'HTTP ' + res.status, responseMs: res.elapsed }
  }

  var data
  try { data = JSON.parse(res.body) } catch (e) {
    return { state: 'OK', message: 'Keycloak responding', responseMs: res.elapsed }
  }

  return {
    state: 'OK',
    message: data.realm || 'Keycloak responding',
    responseMs: res.elapsed,
    streamValues: {
      responseMs: { state: 'OK', value: '' + res.elapsed }
    }
  }
}
