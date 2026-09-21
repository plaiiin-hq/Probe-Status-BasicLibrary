function detect(ctx) {
  try {
    ctx.exec('docker info')
    return { available: true }
  } catch (e) {
    return { available: false }
  }
}
