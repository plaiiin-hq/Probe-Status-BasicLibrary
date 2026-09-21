function check(ctx) {
  var headers = { 'Accept': 'application/vnd.github+json' }
  if (ctx.params.credentials && ctx.params.credentials.token) {
    headers['Authorization'] = 'Bearer ' + ctx.params.credentials.token
  }

  var url = 'https://api.github.com/repos/' + ctx.params.repo + '/actions/runs?per_page=10&status=completed'
  var res = ctx.http.get(url, headers)

  if (!res.ok) {
    return { state: 'ERROR', message: 'GitHub API: HTTP ' + res.status, responseMs: res.elapsed }
  }

  var data = JSON.parse(res.body)
  var runs = data.workflow_runs || []
  var services = []
  var worstState = 'OK'
  var failures = []

  // Group by workflow name, show latest run per workflow
  var seen = {}
  runs.forEach(function(run) {
    if (seen[run.name]) return
    seen[run.name] = true

    var status = 'OK'
    var message = run.conclusion || 'unknown'
    if (run.conclusion === 'failure') {
      status = 'ERROR'
      failures.push(run.name)
    } else if (run.conclusion === 'cancelled' || run.conclusion === 'timed_out') {
      status = 'WARNING'
    }

    if (status === 'ERROR') worstState = 'ERROR'
    else if (status === 'WARNING' && worstState !== 'ERROR') worstState = 'WARNING'

    services.push({
      name: run.name,
      probes: [{ name: 'Latest', status: status, message: message + ' (#' + run.run_number + ')' }]
    })
  })

  return {
    state: worstState,
    message: failures.length > 0 ? failures.join(', ') + ' failing' : Object.keys(seen).length + ' workflows passing',
    responseMs: res.elapsed,
    scriptResult: { services: services }
  }
}
