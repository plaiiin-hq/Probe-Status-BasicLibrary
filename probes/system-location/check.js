function check(ctx) {
  var res = ctx.http.get('http://ip-api.com/json/?fields=status,message,query,city,regionName,country,countryCode,lat,lon,timezone,isp,org,as')

  if (!res.ok) {
    return { state: 'ERROR', message: 'Failed to query location API: HTTP ' + res.status, responseMs: res.elapsed }
  }

  var data = JSON.parse(res.body)

  if (data.status !== 'success') {
    return { state: 'ERROR', message: data.message || 'Location lookup failed', responseMs: res.elapsed }
  }

  var city = data.city || ''
  var region = data.regionName || ''
  var country = data.country || ''
  var location = [city, region, country].filter(function(s) { return s.length > 0 }).join(', ')

  return {
    state: 'OK',
    message: location || data.query || 'Unknown location',
    responseMs: res.elapsed,
    streamValues: {
      ip:        { state: 'OK', value: data.query || '' },
      location:  { state: 'OK', value: location },
      city:      { state: 'OK', value: city },
      region:    { state: 'OK', value: region },
      country:   { state: 'OK', value: country },
      countryCode: { state: 'OK', value: data.countryCode || '' },
      coordinates: { state: 'OK', value: JSON.stringify({ lat: data.lat || 0, lon: data.lon || 0 }) },
      timezone:  { state: 'OK', value: data.timezone || '' },
      isp:       { state: 'OK', value: data.isp || '' },
      org:       { state: 'OK', value: data.org || '' },
      as:        { state: 'OK', value: data.as || '' }
    }
  }
}
