import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

const script = fs.readFileSync(path.join(process.cwd(), "scripts", "setup.ps1"), "utf8")

/** Lines that run, not comments. */
function codeLines(source: string): string[] {
  return source.split("\n").filter((line) => !/^\s*#/.test(line))
}

describe("Windows setup.ps1", () => {
  it("invokes npm.cmd so Restricted execution policy does not load npm.ps1", () => {
    expect(script).toContain("& npm.cmd ci --no-audit --no-fund")
    expect(script).toContain("& npm.cmd run build")
    expect(script).toContain("& npm.cmd run start")
    expect(script).toContain("if ($LASTEXITCODE -ne 0) { Die \"npm ci failed.\" }")
    expect(script).toContain("if ($LASTEXITCODE -ne 0) { Die \"npm run build failed.\" }")
  })

  it("has no bare npm or npx invocations", () => {
    const invocations = codeLines(script).flatMap((line, index) => {
      const matches = [...line.matchAll(/(?:^|[\s;&|])(?:&\s*)?(npm|npx)(?!\.cmd)\b/g)]
      return matches
        .filter((match) => {
          const before = line.slice(0, match.index)
          // Get-Command checks and user-facing messages are not invocations.
          return !/\bHave\s+$/.test(before) && !/"[^"]*$/.test(before)
        })
        .map((match) => `${index + 1}: ${line.trim()} (${match[1]})`)
    })
    expect(invocations).toEqual([])
  })

  it("refreshes Path and finds scoop mpv-git without a shim", () => {
    expect(script).toMatch(/function Find-Mpv \{[\s\S]*Refresh-Path/)
    expect(script).toContain("$env:SCOOP")
    expect(script).toContain("apps\\mpv-git\\current\\mpv.exe")
    expect(script).toContain("apps\\mpv\\current\\mpv.exe")
    expect(script).toContain('Join-Path $_.FullName "current\\mpv.exe"')
  })

  it("persists NIGHTSCREEN_MPV when mpv is found off Path", () => {
    expect(script).toContain('[Environment]::SetEnvironmentVariable("NIGHTSCREEN_MPV"')
    expect(script).toContain("$env:NIGHTSCREEN_MPV = $mpvPath")
    expect(script).toMatch(/if \(\$found -and -not \$found\.OnPath/)
  })

  it("restarts a running server only when Node, mpv, or NIGHTSCREEN_MPV changed", () => {
    expect(script).toContain("$NeedRestart = $false")
    expect(script).toContain("$script:NeedRestart = $true")
    expect(script).toMatch(/if \(Test-App\) \{\s*if \(-not \$NeedRestart\) \{ Skip "already running at \$AppUrl"; return \}/)
    expect(script).toContain("function Stop-App")
    expect(script).toContain('Plan "stop Nightscreen on port $Port and start it again"')
  })
})
