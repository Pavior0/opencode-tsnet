function bytes(n) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(n, 1)) / 10))
  return (n / 1024 ** unit).toFixed(unit ? 1 : 0) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][unit]
}

function traffic(p) {
  return "↓ " + bytes(p.rx) + " · ↑ " + bytes(p.tx)
}

module.exports = { traffic }
