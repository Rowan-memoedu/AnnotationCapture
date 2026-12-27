[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location (Split-Path $PSScriptRoot)
if ((git branch --show-current) -ne 'main') { return }
$revision = git rev-parse HEAD
if ($revision -ne (git rev-parse origin/main)) { throw 'Sync main to origin/main before deploying.' }
$plan = python scripts/product_release.py plan | ConvertFrom-Json
if ($plan.gateway) {
    $inputs = @('gateway', 'scripts/gateway-deploy.cjs', 'scripts/gateway-connection.cjs')
    if (git status --porcelain -- @inputs) { throw 'The gateway source or its deployment scripts have local changes.' }
    if ((python scripts/verify_gateway_release.py $revision --state) -ne 'ready') {
        node scripts/gateway-deploy.cjs
    }
    python scripts/verify_gateway_release.py $revision
    # A host returning after CI's readiness window resumes the release for exactly this main.
    $runs = @(gh run list -R Rowan-memoedu/AnnotationCapture --workflow product-release.yml --commit $revision --limit 1 --json databaseId,status,conclusion | ConvertFrom-Json)
    if ($runs.Count -and $runs[0].status -eq 'completed' -and $runs[0].conclusion -eq 'failure') {
        gh run rerun -R Rowan-memoedu/AnnotationCapture $runs[0].databaseId --failed
    }
}
$macHost = $env:ANNOTATION_MAC_HOST
if (!$macHost) { $macHost = git config --default '' --get annotationcapture.macHost }
if (!$macHost) { return }
if ($macHost -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]*$') { throw 'Invalid Mac SSH host alias.' }
$source = $revision
$version = $plan.version
if (!$plan.desktop) {
    $channel = Invoke-RestMethod -Uri 'https://raw.githubusercontent.com/Rowan-memoedu/AnnotationCapture/release-channel/current.json' -TimeoutSec 20
    $source = $channel.desktop.source
    $version = $channel.desktop.tag_name.Substring(1)
}
if ($source -cnotmatch '^[a-f0-9]{40}$' -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Mac candidate.' }
# Prepare the package at its source commit, then install it with the maintenance code from main.
$mode = if ($plan.publicMac) { 'public' } else { 'local' }
# Respect an existing main checkout even if the maintenance directory is detached.
$checkout = 'set -eu; cd "$HOME/Agent/Projects/AnnotationCapture"; root=$(git for-each-ref --format="%(worktreepath)" refs/heads/main); test -n "$root"; cd "$root"; test "$(git branch --show-current)" = main; test -z "$(git status --porcelain)"; '
$prepare = $checkout + 'git fetch origin main; git merge --ff-only origin/main; git merge-base --is-ancestor {0} HEAD; if test "$(git rev-parse HEAD)" != {0}; then git switch --detach {0}; trap ''git switch main'' EXIT; fi; ANNOTATION_MAC_DISTRIBUTION={2} sh scripts/sync-mac-candidate.sh {0} {1} prepare-only' -f $source,$version,$mode
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes $macHost $prepare
if ($plan.desktop -and $plan.publicMac) {
    $staged = Join-Path 'D:/Artifacts/AnnotationCapture/mac-public' $source
    $null = New-Item -ItemType Directory -Path $staged -Force
    foreach ($file in @("AnnotationCapture-$version-macos-arm64.zip", 'mac-local-receipt.json')) {
        scp -o BatchMode=yes -o StrictHostKeyChecking=yes "${macHost}:Agent/Artifacts/AnnotationCapture/release/$file" $staged
    }
    python scripts/publish_candidate.py $version $source $staged --stage-signed-mac
    gh workflow run product-release.yml -R Rowan-memoedu/AnnotationCapture --ref main -f "source=$source"
}
$install = $checkout + 'release="$HOME/Agent/Artifacts/AnnotationCapture/release"; python3 scripts/install-mac-local.py "$release/AnnotationCapture-{0}-macos-arm64.zip" "$release/mac-local-receipt.json" {1}' -f $version,$source
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes $macHost $install
