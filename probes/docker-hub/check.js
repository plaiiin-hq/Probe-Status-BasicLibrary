function check(ctx) {
  var url = 'https://hub.docker.com/v2/repositories/' + ctx.params.repository + '/'
  var res = ctx.http.get(url)

  if (!res.ok) {
    return { state: 'ERROR', message: 'HTTP ' + res.status, responseMs: res.elapsed }
  }

  var data = JSON.parse(res.body)
  var pullCount = data.pull_count || 0
  var starCount = data.star_count || 0
  var lastUpdated = data.last_updated || ''

  return {
    state: 'OK',
    message: pullCount.toLocaleString() + ' pulls',
    responseMs: res.elapsed,
    streamValues: {
      pulls: { state: 'OK', value: '' + pullCount },
      stars: { state: 'OK', value: '' + starCount },
      lastUpdated: { state: 'OK', value: lastUpdated }
    }
  }
}
