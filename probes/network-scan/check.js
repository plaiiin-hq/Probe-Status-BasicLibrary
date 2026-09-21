/**
 * Network scan probe — discovers hosts on the agent's local network.
 *
 * Uses ARP table (arp -a) to find known hosts, then port-scans each
 * on common service ports. Reports discovered hosts as children.
 */
function check(ctx) {
  var portsStr = ctx.params.ports || '22,80,443,3306,5432,6379,8080,8443,9090,9200'
  var timeout = ctx.params.timeout || 2
  var ports = portsStr.split(',').map(function(p) { return parseInt(p.trim(), 10) })

  // Get ARP table to find hosts on local network
  var hosts = []
  try {
    var arpOutput = ctx.exec('arp -a').output || ''
    var lines = arpOutput.split('\n')
    for (var i = 0; i < lines.length; i++) {
      var match = lines[i].match(/\((\d+\.\d+\.\d+\.\d+)\)/)
      if (match) {
        var ip = match[1]
        // Skip loopback and broadcast
        if (ip !== '127.0.0.1' && !ip.endsWith('.255')) {
          hosts.push(ip)
        }
      }
    }
  } catch (e) {
    ctx.log('ARP scan failed: ' + e.message)
  }

  if (hosts.length === 0) {
    return { state: 'OK', message: 'No hosts found in ARP table' }
  }

  // Port scan each discovered host
  var children = []
  var totalOpen = 0

  for (var h = 0; h < hosts.length; h++) {
    var ip = hosts[h]
    var openPorts = []

    for (var p = 0; p < ports.length; p++) {
      try {
        var result = ctx.tcp.connect(ip, ports[p], timeout)
        if (result.connected) {
          openPorts.push(ports[p])
        }
      } catch (e) {
        // Port closed or unreachable
      }
    }

    if (openPorts.length > 0) {
      totalOpen += openPorts.length

      // Try reverse DNS
      var hostname = ip
      try {
        var dnsResult = ctx.exec('host ' + ip + ' 2>/dev/null || true')
        var dnsMatch = (dnsResult.output || '').match(/domain name pointer (.+)\./)
        if (dnsMatch) hostname = dnsMatch[1]
      } catch (e) {
        // No reverse DNS
      }

      var sv = {}
      sv['ports'] = { state: 'OK', value: openPorts.join(', ') }
      if (hostname !== ip) sv['hostname'] = { state: 'OK', value: hostname }

      children.push({
        name: ip,
        state: 'OK',
        message: openPorts.length + ' open port' + (openPorts.length !== 1 ? 's' : '') + ': ' + openPorts.join(', '),
        streamValues: sv
      })
    }
  }

  return {
    state: 'OK',
    message: children.length + ' host' + (children.length !== 1 ? 's' : '') + ' found, ' + totalOpen + ' open ports',
    children: children
  }
}
