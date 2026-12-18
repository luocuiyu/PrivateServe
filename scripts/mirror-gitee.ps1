#requires -Version 7.4
# Mirror one already published GitHub release. Never send the publisher token to download hosts.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$BuildDirectory,
    [switch]$Publish
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$tag = "v$Version"
$repo = 'luocuiyu/PrivateServe'
$api = "https://gitee.com/api/v5/repos/$repo"
$base = "https://gitee.com/$repo/releases/download/$tag"
$name = "PrivateServe-$Version-Setup.exe"
$build = (Resolve-Path -LiteralPath $BuildDirectory).Path
$installer = Join-Path $build $name
$secrets = Join-Path $env:LOCALAPPDATA 'PrivateServe-Release'
$dest = Join-Path $build "gitee-$Version"
$partSize = 80MB

# Bind the public version and bytes to the official GitHub release.
$github = gh release view $tag --repo $repo --json tagName,isDraft,isPrerelease,assets,name | ConvertFrom-Json
if ($LASTEXITCODE -or !$github -or $github.isDraft -or $github.isPrerelease -or $github.tagName -cne $tag) {
    throw '请先在 GitHub 正式发布此版本。'
}
$asset = $github.assets | Where-Object name -CEQ $name
$hash = (Get-FileHash -LiteralPath $installer).Hash.ToLowerInvariant()
if ($asset.digest -cne "sha256:$hash" -or $asset.size -ne (Get-Item -LiteralPath $installer).Length) {
    throw '本机安装包与 GitHub 正式版不匹配。'
}
$sha512 = [Convert]::ToBase64String([Convert]::FromHexString((Get-FileHash $installer -Algorithm SHA512).Hash))
$metadata = [ordered]@{version=$Version;size=$asset.size;sha512=$sha512;partSize=$partSize}
[byte[]]$payload = [Text.Encoding]::UTF8.GetBytes(($metadata | ConvertTo-Json -Compress))
$rsa = [Security.Cryptography.RSA]::Create()
try {
    $protected = [IO.File]::ReadAllBytes((Join-Path $secrets 'manifest-signing-key.enc'))
    $key = [Security.Cryptography.ProtectedData]::Unprotect($protected,$null,'CurrentUser')
    $read = 0
    $rsa.ImportPkcs8PrivateKey($key, [ref]$read)
    $expected = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../gitee-release.pub'))
    if ($rsa.ExportSubjectPublicKeyInfoPem().Trim() -cne $expected.Replace([string][char]13,'').Trim()) {
        throw '发布密钥与程序公钥不匹配。'
    }
    $signature = $rsa.SignData($payload, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
} finally {
    if ($key) { [Array]::Clear($key,0,$key.Length) }
    $rsa.Dispose()
}

New-Item -ItemType Directory -Force -Path $dest | Out-Null
$manifest = 'windows-x64.json'
[ordered]@{payload=[Convert]::ToBase64String($payload); signature=[Convert]::ToBase64String($signature)} |
    ConvertTo-Json -Compress | Set-Content -LiteralPath "$dest/$manifest" -Encoding utf8NoBOM
$checks = @("$hash  $name")
$files = @()
$stream = [IO.File]::OpenRead($installer)
try {
    while ($stream.Position -lt $stream.Length) {
        $part = "$name." + ($files.Count + 1).ToString('000')
        $buffer = [byte[]]::new([Math]::Min($partSize, $stream.Length - $stream.Position))
        $stream.ReadExactly($buffer,0,$buffer.Length)
        [IO.File]::WriteAllBytes("$dest/$part", $buffer)
        $checks += (Get-FileHash "$dest/$part").Hash.ToLowerInvariant() + "  $part"
        $files += $part
    }
} finally { $stream.Dispose() }
$checks | Set-Content -LiteralPath "$dest/SHA256SUMS.txt" -Encoding ascii
$files += 'SHA256SUMS.txt', $manifest
Write-Output "已准备 $tag 分片和签名清单，安装包 SHA-256 $hash"
if (!$Publish) { return }

$commit = gh api "repos/$repo/commits/$tag" --jq .sha
if ($LASTEXITCODE -or $commit -notmatch '^[a-f0-9]{40}$' -or (Invoke-RestMethod "$api/commits/$tag").sha -ne $commit) {
    throw '请先同步对应的 Git 标签，确保两个仓库的提交一致。'
}
$secure = ConvertTo-SecureString (Get-Content (Join-Path $secrets 'gitee-token.enc') -Raw).Trim()
function Send-GiteeReleaseRequest($Method, $Path, $Fields, $File) {
    $headers = @{ Authorization = 'token ' + [Net.NetworkCredential]::new('', $secure).Password }
    $options = @{Method=$Method; Uri="$api/releases$Path"; Headers=$headers; MaximumRedirection=0; TimeoutSec=1200; SkipHttpErrorCheck=$true}
    if ($File) { $options.Form = @{file=(Get-Item -LiteralPath $File)} }
    else {
        $options.ContentType = 'application/x-www-form-urlencoded; charset=utf-8'
        $options.Body = $Fields
    }
    $response = Invoke-WebRequest @options
    if ($response.StatusCode -notin 200,201) { throw "Gitee 请求失败，HTTP $($response.StatusCode)" }
    $response.Content | ConvertFrom-Json
}
$details = @{tag_name=$tag;name=$github.name;prerelease='true';body="正在同步 GitHub $tag，请等待文件校验完成。"}
$lookup = Invoke-WebRequest "$api/releases/tags/$tag" -SkipHttpErrorCheck
# Gitee also returns HTTP 200 with a JSON null for a tag that has no Release yet.
if ($lookup.StatusCode -eq 404 -or ($lookup.StatusCode -eq 200 -and $lookup.Content.Trim() -eq 'null')) {
    $release = Send-GiteeReleaseRequest POST '' ($details + @{target_commitish=$commit})
} elseif ($lookup.StatusCode -eq 200) {
    $release = $lookup.Content | ConvertFrom-Json
} else { throw "无法查询 Gitee 发行版，HTTP $($lookup.StatusCode)" }
if (!$release.prerelease -or $release.tag_name -cne $tag -or $release.id -notmatch '^\d+$') {
    throw '仅可继续同一版本的预览发布，不覆盖正式版。'
}
$id = $release.id
$existing = Invoke-RestMethod "$api/releases/$id/attach_files?per_page=100"
foreach ($file in $files) {
    if ($file -cnotin $existing.name) {
        Write-Output "上传 $file"
        Send-GiteeReleaseRequest POST "/$id/attach_files" $null "$dest/$file" | Out-Null
    }
    $copy = "$dest/verify-$file"
    Invoke-WebRequest "$base/$file" -OutFile $copy -TimeoutSec 900
    if ((Get-FileHash $copy).Hash -ne (Get-FileHash "$dest/$file").Hash) { throw "匿名下载校验失败 $file" }
    Write-Output "已验证 $file"
}
$parts = ($files | Where-Object { $_ -like '*.exe.*' }) -join ' + '
$details.prerelease = 'false'
$details.body = @"
本发行版同步自 [GitHub $tag](https://github.com/$repo/releases/tag/$tag)。Windows x64 安装包未签名，内嵌 CC Switch 需要 Microsoft Edge WebView2。

### 手动安装

把全部 .001、.002 等分片下载到同一目录，在该目录打开 Windows 命令提示符，执行以下命令。请勿单独运行分片。

    copy /b $parts $name
    certutil -hashfile $name SHA256

核对完整安装包 SHA-256 后再运行安装程序。SHA256SUMS.txt 也提供各个分片的校验值。windows-x64.json 供支持 Gitee 更新的客户端校验使用。

    $hash
"@
$published = Send-GiteeReleaseRequest PATCH "/$id" $details
if ($published.prerelease -or $published.tag_name -cne $tag) { throw '请检查 Gitee 正式发布状态。' }
Write-Output "已正式同步 https://gitee.com/$repo/releases/tag/$tag"
