import { $ } from "bun"
import { copyFile, cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

const [os, arch] = Bun.argv.slice(2)
if ((os !== "darwin" && os !== "linux") || (arch !== "amd64" && arch !== "arm64")) {
  throw new Error("Usage: bun run release:asset <darwin|linux> <amd64|arm64>")
}

const root = join(import.meta.dir, "..")
const { name, version, exports } = await Bun.file(join(root, "package.json")).json() as {
  name: string
  version: string
  exports: Record<string, string>
}
const asset = [name, "v" + version, os, arch].join("-")
const release = join(root, "release")
const work = await mkdtemp(join(tmpdir(), "opencode-tsnet-release-"))
const bundle = join(work, asset)

try {
  await mkdir(join(bundle, "dist"), { recursive: true })
  await mkdir(release, { recursive: true })
  await Promise.all([
    Bun.write(join(bundle, "package.json"), JSON.stringify({ name, version, type: "module", exports }, null, 2) + "\n"),
    copyFile(join(root, "LICENSE"), join(bundle, "LICENSE")),
    copyFile(join(root, "README.md"), join(bundle, "README.md")),
    copyFile(join(root, "DESIGN.md"), join(bundle, "DESIGN.md")),
    cp(join(root, "gui"), join(bundle, "gui"), { recursive: true }),
    ...Object.values(exports).filter((entry) => entry.startsWith("./dist/")).map((entry) => copyFile(join(root, entry), join(bundle, entry))),
  ])

  const node = join(root, "node")
  const executable = join(bundle, "dist", "opencode-tsnet-node")
  const env = { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: "0" }
  await $`go build -mod=readonly -trimpath -ldflags '-s -w' -o ${executable} .`.cwd(node).env(env)
  const format = '{{if and .Module .Module.Version}}{{.Module.Path}}{{"\\t"}}{{.Module.Dir}}{{"\\t"}}{{.Dir}}{{end}}'
  const deps = await $`go list -mod=readonly -deps -f ${format} .`.cwd(node).env(env).text()
  const licenses = join(bundle, "licenses")
  const qrLicense = join(licenses, "uqr")
  await mkdir(qrLicense, { recursive: true })
  await copyFile(join(root, "node_modules", "uqr", "LICENSE"), join(qrLicense, "LICENSE"))
  const seen = new Set<string>()
  for (const row of deps.trim().split("\n").filter(Boolean)) {
    const [module, moduleDir, packageDir] = row.split("\t")
    if (!module || !moduleDir || !packageDir) throw new Error("Incomplete Go dependency information")
    for (const dir of [moduleDir, packageDir]) {
      if (seen.has(dir)) continue
      seen.add(dir)
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^(licen[sc]e|copying|notice|copyright)([._-]|$)/i.test(entry.name)) continue
        const dest = join(licenses, module, relative(moduleDir, dir))
        await mkdir(dest, { recursive: true })
        await copyFile(join(dir, entry.name), join(dest, entry.name))
      }
    }
  }
  const goroot = await $`go env GOROOT`.cwd(node).text().then((text) => text.trim())
  await mkdir(join(licenses, "go"), { recursive: true })
  await copyFile(join(goroot, "LICENSE"), join(licenses, "go", "LICENSE"))
  const archive = join(release, asset + ".tar.gz")
  await $`tar -czf ${archive} -C ${work} ${asset}`
} finally {
  await rm(work, { recursive: true, force: true })
}
