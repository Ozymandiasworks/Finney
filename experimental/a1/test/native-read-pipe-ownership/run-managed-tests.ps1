param(
    [Parameter(Mandatory=$true)][string]$CandidatePath,
    [Parameter(Mandatory=$true)][string]$HarnessPath,
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
$streams=[Collections.ArrayList]::new()
$stage='PRECHECK'
$result=[ordered]@{schema=1;kind='MANAGED_COORDINATOR_ONLY';accepted=$false;stage=$stage;failureType=$null;compileAttempted=$false;compileReturned=$false;harnessAttempted=$false;harnessReturned=$false;inputsPreserved=$false;nativeLaunchInstantiated=$false;targetFrameworkQualified=$false}
function Normal-Path([string]$path,[bool]$directory) {
    if([IO.Path]::GetFullPath($path) -cne $path){throw 'NONCANONICAL_PATH'}
    $root=[IO.Path]::GetPathRoot($path)
    $current=$root
    $parts=$path.Substring($root.Length).Split([char]'\')
    $attributes=[IO.File]::GetAttributes($root)
    if(($attributes -band 16) -eq 0 -or ($attributes -band 1088) -ne 0){throw 'ROOT_TYPE'}
    for($i=0;$i -lt $parts.Length;$i++){
        if($parts[$i].Length -eq 0){throw 'EMPTY_PATH_PART'}
        $current=[IO.Path]::Combine($current,$parts[$i])
        $attributes=[IO.File]::GetAttributes($current)
        if(($attributes -band 1088) -ne 0 -or ((($attributes -band 16) -ne 0) -ne (($i -lt $parts.Length-1) -or $directory))){throw 'PATH_TYPE'}
    }
}
function Hash-Held($stream){
    $algorithm=[Security.Cryptography.SHA256]::Create()
    try{$stream.Position=0;return [Convert]::ToHexString($algorithm.ComputeHash($stream)).ToLowerInvariant()}finally{$algorithm.Dispose()}
}
try {
    if($PSVersionTable.PSEdition -cne 'Core' -or $PSVersionTable.PSVersion.Major -ne 7 -or $ExecutionContext.SessionState.LanguageMode.ToString() -cne 'FullLanguage' -or -not [OperatingSystem]::IsWindows()){throw 'HOST_PS7_REQUIRED'}
    if(-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable('PSExecutionPolicyPreference'))){throw 'POLICY_OVERRIDE_PRESENT'}
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
    try{if([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMINISTRATOR_NOT_ALLOWED'}}finally{$identity.Dispose()}
    Normal-Path $OutputDirectory $true
    if([IO.Path]::GetFileName($OutputDirectory) -cnotmatch '^read-pipe-managed-[0-9a-f]{32}$'){throw 'OUTPUT_DIRECTORY_NAME'}
    $inputs=@(
        @{path=$CandidatePath;bytes=17960;sha256='026d878b5f1a33a6157f1bae9b032d964db9f54c477133d57309d0415ac8a5a5'},
        @{path=$HarnessPath;bytes=23317;sha256='9020fc936cdd8e92e0193c3b58ff808cfd9054807b2a0c36ef82c74ef985d81a'}
    )
    foreach($inputRecord in $inputs){
        Normal-Path $inputRecord.path $false
        $stream=[IO.FileStream]::new($inputRecord.path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        [void]$streams.Add($stream)
        if($stream.Length -ne $inputRecord.bytes -or (Hash-Held $stream) -cne $inputRecord.sha256){throw 'INPUT_IDENTITY'}
    }
    foreach($assembly in [AppDomain]::CurrentDomain.GetAssemblies()){
        if($null -ne $assembly.GetType('FinneyA1Qualification.NativeLaunch',$false,$false) -or $null -ne $assembly.GetType('FinneyReadPipeTests.OwnershipTests',$false,$false)){throw 'PRELOADED_TEST_OR_SOURCE'}
    }
    $stage='COMPILE';$result.compileAttempted=$true
    Add-Type -LiteralPath @($CandidatePath,$HarnessPath) -ErrorAction Stop
    $result.compileReturned=$true
    $stage='HARNESS';$result.harnessAttempted=$true
    $raw=[FinneyReadPipeTests.OwnershipTests]::Run()
    $result.harnessReturned=$true
    if($raw.Length -gt 131072){throw 'HARNESS_OUTPUT_LIMIT'}
    $parsed=$raw|ConvertFrom-Json -Depth 12
    $rawBytes=[Text.UTF8Encoding]::new($false).GetBytes($raw)
    if($rawBytes.Length -gt 262144){throw 'RAW_JSON_LIMIT'}
    $rawPath=[IO.Path]::Combine($OutputDirectory,'raw-result.json')
    $rawFile=[IO.FileStream]::new($rawPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    try{$rawFile.Write($rawBytes,0,$rawBytes.Length);$rawFile.Flush($true)}finally{$rawFile.Dispose()}
    $stage='PRESERVATION'
    for($i=0;$i -lt $inputs.Count;$i++){if($streams[$i].Length -ne $inputs[$i].bytes -or (Hash-Held $streams[$i]) -cne $inputs[$i].sha256){throw 'INPUT_CHANGED'}}
    $result.inputsPreserved=$true
    $result.testResult=$parsed
    $result.accepted=($parsed.total -eq 35 -and $parsed.passed -eq 35 -and $parsed.failed -eq 0 -and $parsed.accepted -eq $true -and $parsed.elapsedMs -lt 60000)
    $stage='DONE'
} catch {
    $result.failureType=$_.Exception.GetType().FullName
} finally {
    foreach($stream in $streams){try{$stream.Dispose()}catch{$result.accepted=$false;$result.failureType='INPUT_DISPOSAL_FAILURE'}}
}
$result.stage=$stage
[Console]::Out.WriteLine(($result|ConvertTo-Json -Depth 16 -Compress))
if($result.accepted){exit 0}else{exit 1}
