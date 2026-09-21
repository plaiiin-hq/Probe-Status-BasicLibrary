function check(ctx) {
  var headers = {}
  if (ctx.params.credentials && ctx.params.credentials.token) {
    headers['Authorization'] = 'Bearer ' + ctx.params.credentials.token
  }

  var res = ctx.http.get(ctx.params.url + '/api/json?tree=jobs[name,color,lastBuild[number,result,timestamp,duration]]', headers)
  if (!res.ok) {
    return { state: 'ERROR', message: 'HTTP ' + res.status, responseMs: res.elapsed }
  }

  var data = JSON.parse(res.body)
  var services = []
  var worstState = 'OK'
  var failedJobs = []

  if (data.jobs) {
    data.jobs.forEach(function(job) {
      var status = 'OK'
      var message = 'stable'
      if (job.color === 'red' || job.color === 'red_anime') {
        status = 'ERROR'
        message = job.lastBuild ? job.lastBuild.result || 'FAILED' : 'FAILED'
        failedJobs.push(job.name)
      } else if (job.color === 'yellow' || job.color === 'yellow_anime') {
        status = 'WARNING'
        message = 'unstable'
      } else if (job.color === 'disabled' || job.color === 'notbuilt') {
        status = 'OK'
        message = job.color
      }

      if (status === 'ERROR') worstState = 'ERROR'
      else if (status === 'WARNING' && worstState !== 'ERROR') worstState = 'WARNING'

      services.push({
        name: job.name,
        probes: [{ name: 'Build', status: status, message: message }]
      })
    })
  }

  return {
    state: worstState,
    message: failedJobs.length > 0 ? failedJobs.join(', ') + ' failing' : data.jobs.length + ' jobs healthy',
    responseMs: res.elapsed,
    scriptResult: { services: services }
  }
}
