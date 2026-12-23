[CmdletBinding(DefaultParameterSetName = 'Provenance')]
param(
  [Parameter(Mandatory = $true, ParameterSetName = 'Provenance')][string]$EvidenceRoot,
  [Parameter(Mandatory = $true, ParameterSetName = 'PathOrder')][switch]$PathOrderOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Resolve-PathOrderTestRoute([string]$parameterSet, [Collections.IDictionary]$boundParameters,
  [bool]$pathOrder, [string]$root) {
  if ($null -eq $boundParameters) { throw 'PATH_ORDER_ROUTE_REJECTED' }
  if ($parameterSet -ceq 'PathOrder') {
    if (-not $boundParameters.ContainsKey('PathOrderOnly') -or $boundParameters.ContainsKey('EvidenceRoot') -or
      -not $pathOrder) { throw 'PATH_ORDER_ROUTE_REJECTED' }
    return 'PathOrder'
  }
  if ($parameterSet -ceq 'Provenance') {
    if (-not $boundParameters.ContainsKey('EvidenceRoot') -or $boundParameters.ContainsKey('PathOrderOnly') -or
      $pathOrder -or $root -cnotmatch '\AC:\\FinneyA1Lab\\evidence\\stock-provenance-tests-[a-f0-9]{32}\z') {
      throw 'PATH_ORDER_ROUTE_REJECTED'
    }
    return 'Provenance'
  }
  throw 'PATH_ORDER_ROUTE_REJECTED'
}

$testRoute = Resolve-PathOrderTestRoute $PSCmdlet.ParameterSetName $PSBoundParameters ([bool]$PathOrderOnly) $EvidenceRoot

function Get-PathOrderTextHash([string]$text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($text)))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Read-PathOrderDefinitions([string]$file, [string]$assertionName, [string]$pathName, [string]$expectedHash) {
  $bytes = [IO.File]::ReadAllBytes($file)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
  if ($hash -cne $expectedHash) { throw 'PATH_ORDER_SOURCE_CHANGED' }
  $text = [Text.UTF8Encoding]::new($false, $true).GetString($bytes)
  $tokens = $null
  $parseErrors = $null
  $ast = [Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count -ne 0) { throw 'PATH_ORDER_SOURCE_PARSE_FAILED' }
  $definitions = @()
  $extents = @()
  foreach ($name in @($assertionName, $pathName)) {
    $selectedDefinitions = @($ast.EndBlock.Statements | Where-Object {
      $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq $name
    })
    if ($selectedDefinitions.Count -ne 1) { throw 'PATH_ORDER_FUNCTION_NOT_UNIQUE' }
    $definition = $selectedDefinitions[0]
    foreach ($command in $definition.FindAll({param($node) $node -is [Management.Automation.Language.CommandAst]}, $true)) {
      if ($command.GetCommandName() -cnotin @($assertionName, 'Test-Path', 'Get-Item')) {
        throw 'PATH_ORDER_UNEXPECTED_SOURCE_COMMAND'
      }
    }
    $definitions += $definition.Extent.Text
    $extents += [ordered]@{name=$name;startOffset=$definition.Extent.StartOffset;endOffset=$definition.Extent.EndOffset
      sha256=(Get-PathOrderTextHash $definition.Extent.Text)}
  }
  return @{name=$pathName;source=$file;sha256=$hash;definitions=$definitions;extents=$extents}
}

function Read-PathOrderValidators {
  return @(
    (Read-PathOrderDefinitions "$PSScriptRoot\provenance.ps1" 'Assert-Stock' 'Resolve-StockPath' '0a895afadb79e2156c743487705268bc61da27c6ea003cf54df7a8f2aadc3a1b'),
    (Read-PathOrderDefinitions "$PSScriptRoot\dispatch.ps1" 'Require' 'Check-Path' 'e658de01bfb2a64ea4731067f642f0f0da54b59263d39f8e43c5103c241fcdc4')
  )
}

function Invoke-ExtendedPathOrderDefinitions($validators) {
  $cases = @(
    @{id='PO-23';depth=0;directory=$false;mode='none'},
    @{id='PO-24';depth=1;directory=$true;mode='none'},
    @{id='PO-25';depth=4;directory=$false;mode='none'},
    @{id='PO-26';depth=16;directory=$true;mode='none'},
    @{id='PO-27';depth=64;directory=$false;mode='none'},
    @{id='PO-28';depth=256;directory=$true;mode='none'},
    @{id='PO-29';depth=510;directory=$true;mode='none';dispatchOnly=$true},
    @{id='PO-30';depth=64;directory=$false;mode='missing';stop=0},
    @{id='PO-31';depth=64;directory=$false;mode='missing';stop=1},
    @{id='PO-32';depth=64;directory=$false;mode='missing';stop=17},
    @{id='PO-33';depth=64;directory=$false;mode='reparse';stop=0},
    @{id='PO-34';depth=64;directory=$false;mode='reparse';stop=17},
    @{id='PO-35';depth=64;directory=$false;mode='type';stop=0},
    @{id='PO-36';depth=64;directory=$false;mode='type';stop=17},
    @{id='PO-37';depth=64;directory=$false;mode='metadata-error';stop=2},
    @{id='PO-38';depth=64;directory=$false;mode='getitem-error';stop=2},
    @{id='PO-39';directory=$true;mode='none';value='C:\FinneyA1Lab\safe\leaf\'
      prefix=@('C:\','C:\FinneyA1Lab','C:\FinneyA1Lab\safe','C:\FinneyA1Lab\safe\leaf','C:\FinneyA1Lab\safe\leaf\')},
    @{id='PO-40';directory=$false;mode='none';value='C:\FinneyA1Lab\\safe\\leaf';normalized='C:\FinneyA1Lab\safe\leaf';provenanceError='STOCK_PATH_ESCAPE'
      prefix=@('C:\','C:\FinneyA1Lab','C:\FinneyA1Lab\safe','C:\FinneyA1Lab\safe\leaf')},
    @{id='PO-41';directory=$false;mode='none';value='c:\FinneyA1Lab\safe\leaf';provenanceError='INVALID_STOCK_PATH'
      prefix=@('c:\','c:\FinneyA1Lab','c:\FinneyA1Lab\safe','c:\FinneyA1Lab\safe\leaf')},
    @{id='PO-42';directory=$false;mode='none';value='C:\finneyA1Lab\safe\leaf';provenanceError='STOCK_PATH_ESCAPE'
      prefix=@('C:\','C:\finneyA1Lab','C:\finneyA1Lab\safe','C:\finneyA1Lab\safe\leaf')},
    @{id='PO-43';directory=$false;mode='none';value=('C:\FinneyA1Lab\' + ('a'*1009))
      prefix=@('C:\','C:\FinneyA1Lab',('C:\FinneyA1Lab\' + ('a'*1009)))},
    @{id='PO-44';directory=$false;mode='none';value=('C:\FinneyA1Lab\' + ('a'*1010));provenanceError='INVALID_STOCK_PATH'
      prefix=@('C:\','C:\FinneyA1Lab',('C:\FinneyA1Lab\' + ('a'*1010)))},
    @{id='PO-45';depth=64;directory=$false;mode='missing';stop=66},
    @{id='PO-46';depth=64;directory=$false;mode='reparse';stop=66},
    @{id='PO-47';depth=64;directory=$false;mode='type';stop=66},
    @{id='PO-48';directory=$true;mode='type';stop=4;value='C:\FinneyA1Lab\safe\leaf\'
      prefix=@('C:\','C:\FinneyA1Lab','C:\FinneyA1Lab\safe','C:\FinneyA1Lab\safe\leaf','C:\FinneyA1Lab\safe\leaf\')}
  )
  foreach ($validatorIndex in 0,1) {
    foreach ($case in $cases) {
      if ($validatorIndex -eq 0 -and $case.ContainsKey('dispatchOnly')) { continue }
      & {
        param($validator, $validatorIndex, $case)
        $lab = 'C:\FinneyA1Lab'
        $value = if ($case.ContainsKey('value')) { $case.value } else { $lab + ('\n' * $case.depth) + '\leaf' }
        $fullCount = if ($case.ContainsKey('prefix')) { $case.prefix.Count } else { $case.depth + 3 }
        if ($value.Length -gt 4096 -or ($case.ContainsKey('depth') -and $case.depth + 2 -gt 512)) {
          throw 'PATH_ORDER_DEFINITION_BUDGET'
        }
        $expectedValue = if ($case.ContainsKey('normalized')) { $case.normalized } else { $value }
        $stop = if ($case.ContainsKey('stop')) { $case.stop } else { $fullCount - 1 }
        $expectedError = switch ($case.mode) {
          'none' { $null }
          'missing' { if ($validatorIndex -eq 0) { 'STOCK_PATH_MISSING' } else { 'MOCK_PATH_MISSING' } }
          'reparse' { if ($validatorIndex -eq 0) { 'STOCK_REPARSE_PATH' } else { 'REPARSE_PATH' } }
          'type' { if ($validatorIndex -eq 0) { 'STOCK_PATH_TYPE' } else { 'WRONG_PATH_TYPE' } }
          'metadata-error' { 'MOCK_METADATA_FAILURE' }
          'getitem-error' { 'MOCK_METADATA_FAILURE' }
          default { throw 'PATH_ORDER_UNKNOWN_DEFINITION' }
        }
        $expectedCalls = ($stop + 1) * $(if ($validatorIndex -eq 0) { 2 } else { 1 })
        if ($validatorIndex -eq 0 -and $case.mode -in @('missing','metadata-error')) { $expectedCalls-- }
        if ($validatorIndex -eq 0 -and $case.ContainsKey('provenanceError')) {
          $expectedError = $case.provenanceError
          $expectedCalls = 0
        }
        $state = @{count=0;lastIndex=-1;unexpected=$false}
        function Confirm-MetadataCall([string]$command, [string]$path) {
          $position = if ($validatorIndex -eq 0) { [int][Math]::Floor($state.count / 2) } else { $state.count }
          $expectedCommand = if ($validatorIndex -eq 0 -and $state.count % 2 -eq 0) { 'Test-Path' } else { 'Get-Item' }
          if ($state.count -ge $expectedCalls) { $state.unexpected=$true; throw 'PATH_ORDER_UNEXPECTED_CALL' }
          $expectedPath = if ($case.ContainsKey('prefix')) { $case.prefix[$position] }
            elseif ($position -eq 0) { 'C:\' }
            elseif ($position -eq 1) { 'C:\FinneyA1Lab' }
            elseif ($position -eq $fullCount - 1) { $value }
            else { 'C:\FinneyA1Lab' + ('\n' * ($position - 1)) }
          $state.count++
          $state.lastIndex = $position
          if ($command -cne $expectedCommand -or $path -cne $expectedPath) {
            $state.unexpected=$true; throw 'PATH_ORDER_UNEXPECTED_CALL'
          }
        }
        function Test-Path {
          [CmdletBinding()]
          param([string]$LiteralPath)
          Confirm-MetadataCall 'Test-Path' $LiteralPath
          if ($state.lastIndex -eq $stop -and $case.mode -eq 'metadata-error') { throw 'MOCK_METADATA_FAILURE' }
          return -not ($state.lastIndex -eq $stop -and $case.mode -eq 'missing')
        }
        function Get-Item {
          [CmdletBinding()]
          param([string]$LiteralPath, [switch]$Force)
          Confirm-MetadataCall 'Get-Item' $LiteralPath
          if ($state.lastIndex -eq $stop) {
            if ($case.mode -eq 'missing') { throw 'MOCK_PATH_MISSING' }
            if ($case.mode -in @('metadata-error','getitem-error')) { throw 'MOCK_METADATA_FAILURE' }
          }
          $isDirectory = $state.lastIndex -lt $fullCount - 1 -or $case.directory
          if ($state.lastIndex -eq $stop -and $case.mode -eq 'type') { $isDirectory = -not $isDirectory }
          $attributes = if ($isDirectory) { [IO.FileAttributes]::Directory } else { [IO.FileAttributes]::Normal }
          if ($state.lastIndex -eq $stop -and $case.mode -eq 'reparse') { $attributes = $attributes -bor [IO.FileAttributes]::ReparsePoint }
          return [pscustomobject]@{PSIsContainer=$isDirectory;Attributes=$attributes}
        }
        foreach ($definition in $validator.definitions) { . ([scriptblock]::Create($definition)) }
        $failure = $null
        $observedValue = $null
        $returned = $false
        try {
          $observedValue = if ($validatorIndex -eq 0) { Resolve-StockPath $value $lab $case.directory }
            else { Check-Path $value $case.directory }
          $returned = $true
        } catch { $failure = $_.Exception.Message }
        $outcomeMatches = if ($null -eq $expectedError) {
          $returned -and $null -eq $failure -and $observedValue -is [string] -and $observedValue -ceq $expectedValue
        } else { -not $returned -and $failure -ceq $expectedError }
        $orderMatches = -not $state.unexpected -and $state.count -eq $expectedCalls
        [ordered]@{id=$case.id;validator=$validator.name;sourceSha256=$validator.sha256
          passed=($outcomeMatches -and $orderMatches);inputLength=$value.Length;componentCount=$fullCount
          expectedError=$expectedError;observedError=$failure;returned=$returned
          expectedMetadataCount=$expectedCalls;observedMetadataCount=$state.count;exactOrder=$orderMatches
          evidence='STREAMING MOCKED CALL COMPARISONS; NOT PEAK MEMORY MEASUREMENT'
          acceptance='UNQUALIFIED';independentVerification='NOT PERFORMED'}
      } $validators[$validatorIndex] $validatorIndex $case
    }
  }
}

function Read-PathOrderRouteSeam {
  $file = $PSCommandPath
  $bytes = [IO.File]::ReadAllBytes($file)
  $text = [Text.UTF8Encoding]::new($false, $true).GetString($bytes)
  $tokens = $null
  $parseErrors = $null
  $ast = [Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count -ne 0 -or $null -eq $ast.ParamBlock) { throw 'PATH_ORDER_ROUTE_PARSE_FAILED' }
  $routeFunctions = @($ast.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq 'Resolve-PathOrderTestRoute'
  })
  $selectors = @($ast.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.AssignmentStatementAst] -and $_.Left.Extent.Text -ceq '$testRoute'
  })
  $mockBranches = @($ast.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.IfStatementAst] -and $_.Clauses.Count -eq 1 -and
      $_.Clauses[0].Item1.Extent.Text -ceq '$testRoute -ceq ''PathOrder'''
  })
  $normalGuards = @($ast.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.IfStatementAst] -and $_.Clauses.Count -eq 1 -and
      $_.Clauses[0].Item1.Extent.Text -ceq '$testRoute -cne ''Provenance'''
  })
  $loads = @($ast.EndBlock.Statements | Where-Object { $_.Extent.Text -ceq '. "$PSScriptRoot\provenance.ps1"' })
  if ($routeFunctions.Count -ne 1 -or $selectors.Count -ne 1 -or $mockBranches.Count -ne 1 -or
    $normalGuards.Count -ne 1 -or $loads.Count -ne 1 -or $null -ne $mockBranches[0].ElseClause) {
    throw 'PATH_ORDER_ROUTE_EXTENT_NOT_UNIQUE'
  }
  $routeFunction = $routeFunctions[0]
  $mockBranch = $mockBranches[0]
  $body = $mockBranch.Clauses[0].Item2
  if ($ast.ParamBlock.Extent.EndOffset -gt $routeFunction.Extent.StartOffset -or
    $routeFunction.Extent.EndOffset -gt $selectors[0].Extent.StartOffset -or
    $selectors[0].Extent.EndOffset -gt $mockBranch.Extent.StartOffset -or
    $mockBranch.Extent.EndOffset -gt $normalGuards[0].Extent.StartOffset -or
    $normalGuards[0].Extent.EndOffset -gt $loads[0].Extent.StartOffset) { throw 'PATH_ORDER_ROUTE_EXTENT_ORDER' }
  $prefix = $text.Substring(0, $routeFunction.Extent.StartOffset)
  $mockSentinel = '{ return "PATH_ORDER_CONTINUATION" }'
  $normalSentinel = 'return "PROVENANCE_CONTINUATION"'
  $substitutedBranch = $text.Substring($mockBranch.Extent.StartOffset, $body.Extent.StartOffset - $mockBranch.Extent.StartOffset) +
    $mockSentinel + $text.Substring($body.Extent.EndOffset, $mockBranch.Extent.EndOffset - $body.Extent.EndOffset)
  $newline = [Environment]::NewLine
  $source = $prefix + $routeFunction.Extent.Text + $newline + $selectors[0].Extent.Text + $newline +
    $substitutedBranch + $newline + $normalGuards[0].Extent.Text + $newline + $normalSentinel
  $seamTokens = $null
  $seamErrors = $null
  $seamAst = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$seamTokens, [ref]$seamErrors)
  if ($seamErrors.Count -ne 0) { throw 'PATH_ORDER_ROUTE_SEAM_PARSE_FAILED' }
  foreach ($command in $seamAst.FindAll({param($node) $node -is [Management.Automation.Language.CommandAst]}, $true)) {
    if ($command.GetCommandName() -cnotin @('Set-StrictMode','Resolve-PathOrderTestRoute')) {
      throw 'PATH_ORDER_UNEXPECTED_ROUTE_COMMAND'
    }
  }
  $extents = @([ordered]@{name='parameter declarations and prelude';startOffset=0;endOffset=$routeFunction.Extent.StartOffset
    sha256=(Get-PathOrderTextHash $prefix)})
  foreach ($pair in @(@{name='route function';ast=$routeFunction},@{name='route assignment';ast=$selectors[0]},
    @{name='mock branch';ast=$mockBranch},@{name='normal route guard';ast=$normalGuards[0]},@{name='module load';ast=$loads[0]})) {
    $extents += [ordered]@{name=$pair.name;startOffset=$pair.ast.Extent.StartOffset;endOffset=$pair.ast.Extent.EndOffset
      sha256=(Get-PathOrderTextHash $pair.ast.Extent.Text)}
  }
  return @{source=$file;sha256=(Get-PathOrderTextHash $text);script=$source;routeDefinition=$routeFunction.Extent.Text
    extents=$extents;substitutions=@(
      @{startOffset=$body.Extent.StartOffset;endOffset=$body.Extent.EndOffset;originalSha256=(Get-PathOrderTextHash $body.Extent.Text);replacement=$mockSentinel},
      @{startOffset=$loads[0].Extent.StartOffset;endOffset=$loads[0].Extent.EndOffset;originalSha256=(Get-PathOrderTextHash $loads[0].Extent.Text);replacement=$normalSentinel})
    seamSha256=(Get-PathOrderTextHash $source)}
}

function Invoke-PathOrderRouteDefinitions {
  $seam = Read-PathOrderRouteSeam
  $compiled = [scriptblock]::Create($seam.script)
  $validRoot = 'C:\FinneyA1Lab\evidence\stock-provenance-tests-' + ('a'*32)
  $cases = @(
    @{id='RT-01';parameters=@{PathOrderOnly=$true};expected='PATH_ORDER_CONTINUATION';error=$null},
    @{id='RT-02';parameters=@{PathOrderOnly=$false};expected=$null;error='PATH_ORDER_ROUTE_REJECTED'},
    @{id='RT-03';parameters=@{};expected=$null;error='BINDING_FAILED'},
    @{id='RT-04';parameters=@{PathOrderOnly=$true;EvidenceRoot=$validRoot};expected=$null;error='BINDING_FAILED'},
    @{id='RT-05';parameters=@{EvidenceRoot=$validRoot};expected='PROVENANCE_CONTINUATION';error=$null},
    @{id='RT-06';parameters=@{EvidenceRoot='C:\outside'};expected=$null;error='PATH_ORDER_ROUTE_REJECTED'},
    @{id='RT-07';state=@{set='Unknown';bound=@{};switch=$true;root=$validRoot};expected=$null;error='PATH_ORDER_ROUTE_REJECTED'},
    @{id='RT-08';state=@{set='PathOrder';bound=@{};switch=$true;root=''};expected=$null;error='PATH_ORDER_ROUTE_REJECTED'},
    @{id='RT-10';state=@{set='Provenance';bound=@{EvidenceRoot=$validRoot};switch=$true;root=$validRoot};expected=$null;error='PATH_ORDER_ROUTE_REJECTED'},
    @{id='RT-11';parameters=@{EvidenceRoot=($validRoot + "`n")};expected=$null;error='PATH_ORDER_ROUTE_REJECTED'},
    @{id='RT-12';parameters=@{EvidenceRoot=''};expected=$null;error='BINDING_FAILED'},
    @{id='RT-13';parameters=@{EvidenceRoot=$null};expected=$null;error='BINDING_FAILED'}
  )
  foreach ($case in $cases) {
    $observed = @()
    $failure = $null
    $failureId = $null
    $bindingFailed = $false
    try {
      if ($case.ContainsKey('state')) {
        $observed = @(& {
          param($definition, $state)
          . ([scriptblock]::Create($definition))
          Resolve-PathOrderTestRoute $state.set $state.bound $state.switch $state.root
        } $seam.routeDefinition $case.state)
      } else {
        $arguments = $case.parameters
        $observed = @(& $compiled @arguments)
      }
    } catch {
      $failure = $_.Exception.Message
      $failureId = $_.FullyQualifiedErrorId
      $bindingFailed = $_.Exception -is [Management.Automation.ParameterBindingException]
    }
    $passed = if ($case.error -ceq 'BINDING_FAILED') {
      $bindingFailed -and $observed.Count -eq 0
    } elseif ($null -ne $case.error) {
      $failure -ceq $case.error -and -not $bindingFailed -and $observed.Count -eq 0
    } else { $null -eq $failure -and $observed.Count -eq 1 -and $observed[0] -ceq $case.expected }
    [ordered]@{id=$case.id;passed=$passed;expected=$case.expected;expectedError=$case.error;observed=$observed
      error=$failure;errorId=$failureId;bindingFailure=$bindingFailed;source=$seam.source;sourceSha256=$seam.sha256
      seamSha256=$seam.seamSha256;extents=$seam.extents;substitutions=$seam.substitutions
      evidence='EXACT DECLARATIONS/ROUTE WITH INERT CONTINUATION SUBSTITUTIONS; FULL CONNECTION STATIC ONLY'
      acceptance='UNQUALIFIED';independentVerification='NOT PERFORMED'}
  }
}

function Invoke-PathOrderDefinitions($validators) {
  $root = 'C:\'
  $labRoot = 'C:\FinneyA1Lab'
  $parent = 'C:\FinneyA1Lab\safe'
  $leaf = 'C:\FinneyA1Lab\safe\leaf'
  $all = @($root, $labRoot, $parent, $leaf)
  $cases = @(
    @{id='PO-01';name='valid file';directory=$false;change='none';at=$null;prefix=$all;codes=@($null,$null)},
    @{id='PO-02';name='valid directory';directory=$true;change='none';at=$null;prefix=$all;codes=@($null,$null)},
    @{id='PO-03';name='drive root reparse';directory=$false;change='reparse';at=$root;prefix=@($root);codes=@('STOCK_REPARSE_PATH','REPARSE_PATH')},
    @{id='PO-04';name='lab ancestor reparse';directory=$false;change='reparse';at=$labRoot;prefix=@($root,$labRoot);codes=@('STOCK_REPARSE_PATH','REPARSE_PATH')},
    @{id='PO-05';name='intermediate reparse';directory=$false;change='reparse';at=$parent;prefix=@($root,$labRoot,$parent);codes=@('STOCK_REPARSE_PATH','REPARSE_PATH')},
    @{id='PO-06';name='leaf reparse';directory=$false;change='reparse';at=$leaf;prefix=$all;codes=@('STOCK_REPARSE_PATH','REPARSE_PATH')},
    @{id='PO-07';name='missing drive root';directory=$false;change='missing';at=$root;prefix=@($root);codes=@('STOCK_PATH_MISSING','MOCK_PATH_MISSING')},
    @{id='PO-08';name='missing lab ancestor';directory=$false;change='missing';at=$labRoot;prefix=@($root,$labRoot);codes=@('STOCK_PATH_MISSING','MOCK_PATH_MISSING')},
    @{id='PO-09';name='missing intermediate';directory=$false;change='missing';at=$parent;prefix=@($root,$labRoot,$parent);codes=@('STOCK_PATH_MISSING','MOCK_PATH_MISSING')},
    @{id='PO-10';name='missing leaf';directory=$false;change='missing';at=$leaf;prefix=$all;codes=@('STOCK_PATH_MISSING','MOCK_PATH_MISSING')},
    @{id='PO-11';name='drive root is file';directory=$false;change='type';at=$root;prefix=@($root);codes=@('STOCK_PATH_TYPE','WRONG_PATH_TYPE')},
    @{id='PO-12';name='lab ancestor is file';directory=$false;change='type';at=$labRoot;prefix=@($root,$labRoot);codes=@('STOCK_PATH_TYPE','WRONG_PATH_TYPE')},
    @{id='PO-13';name='intermediate is file';directory=$false;change='type';at=$parent;prefix=@($root,$labRoot,$parent);codes=@('STOCK_PATH_TYPE','WRONG_PATH_TYPE')},
    @{id='PO-14';name='file leaf is directory';directory=$false;change='type';at=$leaf;prefix=$all;codes=@('STOCK_PATH_TYPE','WRONG_PATH_TYPE')},
    @{id='PO-15';name='directory leaf is file';directory=$true;change='type';at=$leaf;prefix=$all;codes=@('STOCK_PATH_TYPE','WRONG_PATH_TYPE')},
    @{id='PO-16';name='outside lab';directory=$false;change='none';at=$null;value='C:\Other\leaf';prefix=@();codes=@('STOCK_PATH_ESCAPE','OUTSIDE_LAB')},
    @{id='PO-17';name='sibling prefix';directory=$false;change='none';at=$null;value='C:\FinneyA1Lab-other\leaf';prefix=@();codes=@('STOCK_PATH_ESCAPE','OUTSIDE_LAB')},
    @{id='PO-18';name='parent traversal escape';directory=$false;change='none';at=$null;value='C:\FinneyA1Lab\..\Other\leaf';prefix=@();codes=@('STOCK_PATH_ESCAPE','OUTSIDE_LAB')},
    @{id='PO-19';name='different drive';directory=$false;change='none';at=$null;value='D:\FinneyA1Lab\safe\leaf';prefix=@();codes=@('STOCK_PATH_ESCAPE','OUTSIDE_LAB')},
    @{id='PO-20';name='UNC rejected lexically';directory=$false;change='none';at=$null;value='\\server\share\leaf';prefix=@();codes=@('INVALID_STOCK_PATH','OUTSIDE_LAB')},
    @{id='PO-21';name='existing lab-root grammar';directory=$true;change='none';at=$null;value=$labRoot;normalized=$labRoot;prefix=@($root,$labRoot);provenancePrefix=@();codes=@('STOCK_PATH_ESCAPE',$null)},
    @{id='PO-22';name='existing canonicalization grammar';directory=$false;change='none';at=$null;value='C:\FinneyA1Lab\safe\.\leaf';normalized=$leaf;prefix=$all;provenancePrefix=@();codes=@('STOCK_PATH_ESCAPE',$null)}
  )
  $results = @()
  for ($validatorIndex=0; $validatorIndex -lt $validators.Count; $validatorIndex++) {
    $validator = $validators[$validatorIndex]
    foreach ($case in $cases) {
      $result = & {
        param($validator, $validatorIndex, $case, $all, $leaf)
        $lab = 'C:\FinneyA1Lab'
        $calls = [Collections.Generic.List[string]]::new()
        $items = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
        foreach ($path in $all) {
          $isDirectory = $path -cne $leaf -or $case.directory
          $attributes = if ($isDirectory) { [IO.FileAttributes]::Directory } else { [IO.FileAttributes]::Normal }
          $items.Add($path, [pscustomobject]@{PSIsContainer=$isDirectory;Attributes=$attributes})
        }
        switch ($case.change) {
          'missing' { $null = $items.Remove($case.at) }
          'reparse' { $items[$case.at].Attributes = $items[$case.at].Attributes -bor [IO.FileAttributes]::ReparsePoint }
          'type' {
            $items[$case.at].PSIsContainer = -not $items[$case.at].PSIsContainer
            $items[$case.at].Attributes = if ($items[$case.at].PSIsContainer) {
              [IO.FileAttributes]::Directory
            } else { [IO.FileAttributes]::Normal }
          }
        }
        function Test-Path {
          [CmdletBinding()]
          param([string]$LiteralPath)
          $calls.Add("Test-Path:$LiteralPath")
          return $items.ContainsKey($LiteralPath)
        }
        function Get-Item {
          [CmdletBinding()]
          param([string]$LiteralPath, [switch]$Force)
          $calls.Add("Get-Item:$LiteralPath")
          if (-not $items.ContainsKey($LiteralPath)) { throw 'MOCK_PATH_MISSING' }
          return $items[$LiteralPath]
        }
        foreach ($definition in $validator.definitions) { . ([scriptblock]::Create($definition)) }
        $value = if ($case.ContainsKey('value')) { $case.value } else { $leaf }
        $expectedValue = if ($case.ContainsKey('normalized')) { $case.normalized } else { $value }
        $prefix = if ($validatorIndex -eq 0 -and $case.ContainsKey('provenancePrefix')) {
          $case.provenancePrefix
        } else { $case.prefix }
        $expectedCalls = @()
        foreach ($path in $prefix) {
          if ($validatorIndex -eq 0) {
            $expectedCalls += "Test-Path:$path"
            if ($case.change -eq 'missing' -and $case.at -ceq $path) { continue }
          }
          $expectedCalls += "Get-Item:$path"
        }
        $observedValue = $null
        $failure = $null
        $returned = $false
        try {
          $observedValue = if ($validatorIndex -eq 0) {
            Resolve-StockPath $value $lab $case.directory
          } else { Check-Path $value $case.directory }
          $returned = $true
        } catch { $failure = $_.Exception.Message }
        $expectedError = $case.codes[$validatorIndex]
        $outcomeMatches = if ($null -eq $expectedError) {
          $returned -and $null -eq $failure -and $observedValue -is [string] -and $observedValue -ceq $expectedValue
        } else { -not $returned -and $failure -ceq $expectedError }
        $orderMatches = $calls.Count -eq $expectedCalls.Count -and
          ($calls -join '|') -ceq ($expectedCalls -join '|')
        return [ordered]@{id=$case.id;name=$case.name;validator=$validator.name
          source=$validator.source;sourceSha256=$validator.sha256;passed=($outcomeMatches -and $orderMatches)
          expectedError=$expectedError;observedError=$failure;returned=$returned;observedValue=$observedValue
          expectedMetadataCalls=$expectedCalls;observedMetadataCalls=@($calls.ToArray());exactOrder=$orderMatches
          evidence='MOCKED METADATA CALL ORDER ONLY';acceptance='UNQUALIFIED';independentVerification='NOT PERFORMED'}
      } $validator $validatorIndex $case $all $leaf
      $results += $result
    }
  }
  return $results
}

if ($testRoute -ceq 'PathOrder') {
  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'WINDOWS_PATH_SEMANTICS_REQUIRED' }
  if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { throw 'PATH_ORDER_LANGUAGE_UNQUALIFIED' }
  if ([Environment]::GetCommandLineArgs() -inotcontains '-NonInteractive') { throw 'PATH_ORDER_NONINTERACTIVE_REQUIRED' }
  $validators = @(Read-PathOrderValidators)
  $pathResults = @(Invoke-PathOrderDefinitions $validators) + @(Invoke-ExtendedPathOrderDefinitions $validators)
  $routeResults = @(Invoke-PathOrderRouteDefinitions)
  if ($pathResults.Count -ne 95 -or $routeResults.Count -ne 12) { throw 'PATH_ORDER_CASE_COUNT_MISMATCH' }
  $failed = @($pathResults | Where-Object { -not $_.passed }).Count + @($routeResults | Where-Object { -not $_.passed }).Count
  [ordered]@{version=2;kind='SYNTHETIC_EXACT_FUNCTION_PATH_ORDER';cases=$pathResults;routes=$routeResults
    sources=@($validators | ForEach-Object { @{source=$_.source;sha256=$_.sha256;extents=$_.extents} })
    count=($pathResults.Count+$routeResults.Count);passed=($pathResults.Count+$routeResults.Count-$failed);failed=$failed
    filesystemFixturesCreated=0;dispatcherTopLevelInvoked=$false;nativeInvocations=0
    limitation='Mocked ordered calls do not prove Windows metadata behavior or check/use race resistance'
  } | ConvertTo-Json -Depth 16
  if ($failed -gt 0) { exit 1 }
  return
}

if ($testRoute -cne 'Provenance') { throw 'PATH_ORDER_ROUTE_REJECTED' }

. "$PSScriptRoot\provenance.ps1"

Assert-Stock ($EvidenceRoot -cmatch '\AC:\\FinneyA1Lab\\evidence\\stock-provenance-tests-[a-f0-9]{32}\z' -and
  -not (Test-Path -LiteralPath $EvidenceRoot)) 'NEW_TEST_EVIDENCE_REQUIRED'
$null = Resolve-StockPath 'C:\FinneyA1Lab\evidence' 'C:\FinneyA1Lab' $true
$null = New-Item -ItemType Directory -Path $EvidenceRoot
$testSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
$utf8 = [Text.UTF8Encoding]::new($false)
$script:gitFixture = $null
$script:continuations = 0
$now = [DateTimeOffset]::Parse('2026-10-17T05:00:00Z')

function Test-JsonBytes($value) { return $utf8.GetBytes(($value | ConvertTo-Json -Depth 32) + "`n") }
function Test-Hash([byte[]]$bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function Write-TestFile([string]$file, [byte[]]$bytes) {
  $parent = [IO.Path]::GetDirectoryName($file)
  if (-not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Path $parent -Force }
  $stream = [IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
  try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
}

# The filesystem/hash gate is real; only the external Git command result is substituted.
function Read-StockGitState([string]$source) { return $script:gitFixture }

function New-TestFixture([int]$number) {
  $lab = "$EvidenceRoot\case-$number"
  $id = ('{0:x32}' -f $number)
  $delivery = "$lab\evidence\stock-tooling-v2-$id"
  $root = "$delivery\tooling"
  $files = @()
  $contents = @{}
  foreach ($relative in Get-StockLayout) {
    $bytes = [IO.File]::ReadAllBytes((Join-Path $testSource $relative))
    $contents[$relative] = $bytes
    $files += [pscustomobject]@{relative=$relative;bytes=$bytes.Length;sha256=(Test-Hash $bytes)}
  }
  $matrix = 'docs/a1-offline/stock-startup-v1/CASE_MATRIX.json'
  $archive = $utf8.GetBytes('Synthetic hash fixture only, not a Git export or package')
  $source = 'a0e5890e612c81fda4d2698f78dbe4b81fba3e0d'
  $requirement = 'ec6524ebdc4be39279ba356e23020a8d7e45d0d06dcad878c48bb8cbf40a3fb6'
  $manifest = [ordered]@{version=2;format='git-archive-zip-raw-v1';toolingCommit=('1'*40)
    packageSource=$source;requirementHash=$requirement;caseMatrixPath=$matrix
    caseMatrixSha256=(Test-Hash $contents[$matrix]);deliverySha256=(Test-Hash $archive)
    deliveryBytes=$archive.Length;files=$files}
  $ledger = [ordered]@{version=1;scope='FIRST_FEASIBILITY';caseId='S02-REOPEN';network='xec-regtest'
    profile='client-b';runId=$id;maximumCandidateAttempts=1;candidateAttempts=0;dispatcherInvocations=0
    previousCheckpointSha256=('8'*64)}
  $approval = [ordered]@{version=2;stage='II';scope='FIRST_FEASIBILITY';authorized=$true
    ownerApproval='SYNTHETIC VALIDATION ONLY';runId=$id;caseId='S02-REOPEN';network='xec-regtest';profile='client-b'
    validFrom='2026-10-17T04:59:00Z';expires='2026-10-17T05:01:00Z';packageSource=$source
    packageSourceRoot="$lab\source";requirementHash=$requirement;toolingCommit=('1'*40);deliveryId=$id
    toolingRoot=$root;caseMatrixSha256=$manifest.caseMatrixSha256
    toolingManifest=@{path="$delivery\manifest.json";sha256=$null}
    toolingArchive=@{path="$delivery\tooling.zip";sha256=$manifest.deliverySha256}
    attemptLedger=@{path="$lab\ledger.json";sha256=$null}}
  return @{lab=$lab;root=$root;delivery=$delivery;contents=$contents;manifest=$manifest;approval=$approval
    ledger=$ledger;archive=$archive;omit=$null;extra=$null;reparse=$false;gitEntry=$true
    scriptDirectory="$root\experimental\a1\test\stock-startup-v1"
    git=@{root="$lab\source";head=$source;status=@()};approvalPin=$null;manifestPin=$null
    callCase='S02-REOPEN';callNetwork='xec-regtest';callProfile='client-b'}
}

function Save-TestFixture($fixture) {
  foreach ($relative in @($fixture.contents.Keys)) {
    if ($relative -cne $fixture.omit) {
      Write-TestFile (Join-Path $fixture.root $relative) $fixture.contents[$relative]
    }
  }
  if ($fixture.extra) { Write-TestFile (Join-Path $fixture.root $fixture.extra) $utf8.GetBytes('unexpected') }
  if ($fixture.reparse) {
    $target = "$($fixture.lab)\reparse-target"
    $null = New-Item -ItemType Directory -Path $target
    $null = New-Item -ItemType Junction -Path "$($fixture.root)\link" -Target $target
  }
  $null = New-Item -ItemType Directory -Path "$($fixture.lab)\source" -Force
  if ($fixture.gitEntry) { Write-TestFile "$($fixture.lab)\source\.git" $utf8.GetBytes('synthetic Git marker') }
  Write-TestFile "$($fixture.delivery)\tooling.zip" $fixture.archive
  $manifestBytes = Test-JsonBytes $fixture.manifest
  Write-TestFile "$($fixture.delivery)\manifest.json" $manifestBytes
  $fixture.approval.toolingManifest.sha256 = if ($fixture.manifestPin) { $fixture.manifestPin } else { Test-Hash $manifestBytes }
  $ledgerBytes = Test-JsonBytes $fixture.ledger
  Write-TestFile "$($fixture.lab)\ledger.json" $ledgerBytes
  $fixture.approval.attemptLedger.sha256 = Test-Hash $ledgerBytes
  $approvalBytes = Test-JsonBytes $fixture.approval
  Write-TestFile "$($fixture.lab)\approval.json" $approvalBytes
  if (-not $fixture.approvalPin) { $fixture.approvalPin = Test-Hash $approvalBytes }
}

function Change-TestMatrix($fixture, [scriptblock]$change) {
  $relative = 'docs/a1-offline/stock-startup-v1/CASE_MATRIX.json'
  $matrix = $utf8.GetString($fixture.contents[$relative]) | ConvertFrom-Json
  & $change $matrix
  $bytes = Test-JsonBytes $matrix
  $fixture.contents[$relative] = $bytes
  $entry = @($fixture.manifest.files | Where-Object { $_.relative -ceq $relative })[0]
  $entry.bytes = $bytes.Length
  $entry.sha256 = Test-Hash $bytes
  $fixture.manifest.caseMatrixSha256 = $entry.sha256
  $fixture.approval.caseMatrixSha256 = $entry.sha256
}

$cases = @(
  @{name='distinct frozen source and approved tooling without staged .git';code=$null;change={param($f)}},
  @{name='wrong package root';code='STOCK_SUBJECT_BINDING';change={param($f) $f.approval.packageSourceRoot+='-wrong'}},
  @{name='wrong tooling root';code='STOCK_ROOT_BINDING';change={param($f) $f.approval.toolingRoot+='-wrong'}},
  @{name='parent-repository fallback';code='STOCK_PACKAGE_SOURCE_MISMATCH';change={param($f) $f.git.root=$f.lab}},
  @{name='swapped package and tooling commits';code='STOCK_PACKAGE_SOURCE_MISMATCH';change={param($f) $f.git.head=$f.approval.toolingCommit}},
  @{name='package commit used as tooling';code='STOCK_SUBJECT_BINDING';change={param($f) $f.approval.toolingCommit=$f.manifest.packageSource}},
  @{name='stale approved tooling commit';code='STOCK_MANIFEST_BINDING';change={param($f) $f.approval.toolingCommit='f21755ac7700b42eb927a901d3a545794505945b'}},
  @{name='wrong archive pin';code='STOCK_MANIFEST_BINDING';change={param($f) $f.approval.toolingArchive.sha256='0'*64}},
  @{name='changed archive';code='STOCK_DELIVERY_CHANGED';change={param($f) $f.archive=$utf8.GetBytes('changed')}},
  @{name='substituted approval';code='STOCK_RECORD_CHANGED';change={param($f) $f.approvalPin='0'*64}},
  @{name='substituted manifest';code='STOCK_RECORD_CHANGED';change={param($f) $f.manifestPin='0'*64}},
  @{name='changed native helper';code='STOCK_FILE_CHANGED';change={param($f) $f.contents['experimental/a1/test/stock-startup-v1/NativeLaunch.cs']=$utf8.GetBytes('changed')}},
  @{name='wrong recorded file hash';code='STOCK_FILE_CHANGED';change={param($f) $f.manifest.files[0].sha256='0'*64}},
  @{name='missing matrix';code='STOCK_PATH_MISSING';change={param($f) $f.omit='docs/a1-offline/stock-startup-v1/CASE_MATRIX.json'}},
  @{name='missing executable dependency';code='STOCK_PATH_MISSING';change={param($f) $f.omit='experimental/a1/test/stock-startup-v1/classify.js'}},
  @{name='extra executable dependency';code='STOCK_EXTRA_FILE';change={param($f) $f.extra='experimental/a1/test/stock-startup-v1/injected.ps1'}},
  @{name='no staged Git metadata permitted';code='STOCK_EXTRA_FILE';change={param($f) $f.extra='.git'}},
  @{name='duplicate manifest entry';code='STOCK_INVENTORY_ENTRY';change={param($f) $f.manifest.files[1]=$f.manifest.files[0]}},
  @{name='case-alias entry';code='STOCK_INVENTORY_ENTRY';change={param($f) $f.manifest.files[0].relative=$f.manifest.files[0].relative.ToUpperInvariant()}},
  @{name='traversal entry';code='STOCK_INVENTORY_ENTRY';change={param($f) $f.manifest.files[0].relative='../outside.ps1'}},
  @{name='reparse entry';code='STOCK_REPARSE_ENTRY';change={param($f) $f.reparse=$true}},
  @{name='entry root traversal';code='STOCK_ROOT_BINDING';change={param($f) $f.scriptDirectory+='\..'}},
  @{name='wrong matrix pin';code='STOCK_MANIFEST_BINDING';change={param($f) $f.approval.caseMatrixSha256='0'*64}},
  @{name='wrong matrix relative path';code='STOCK_MANIFEST_BINDING';change={param($f) $f.manifest.caseMatrixPath='CASE_MATRIX.json'}},
  @{name='rebound matrix wrong source';code='STOCK_MATRIX_BINDING';change={param($f) Change-TestMatrix $f {param($m) $m.packageSource='1'*40}}},
  @{name='rebound matrix wrong requirement';code='STOCK_MATRIX_BINDING';change={param($f) Change-TestMatrix $f {param($m) $m.requirementSha256='0'*64}}},
  @{name='rebound matrix wrong case';code='STOCK_CASE_BINDING';change={param($f) Change-TestMatrix $f {param($m) ($m.cases | Where-Object {$_.id -ceq 'S02-REOPEN'}).create=$true}}},
  @{name='rebound matrix duplicate case';code='STOCK_DUPLICATE_CASE';change={param($f) Change-TestMatrix $f {param($m) $m.cases[1].id=$m.cases[0].id}}},
  @{name='old manifest schema';code='STOCK_MANIFEST_BINDING';change={param($f) $f.manifest.version=1}},
  @{name='wrong requirement';code='STOCK_SUBJECT_BINDING';change={param($f) $f.approval.requirementHash='0'*64}},
  @{name='wrong package source';code='STOCK_SUBJECT_BINDING';change={param($f) $f.approval.packageSource='1'*40}},
  @{name='expired authorization';code='STOCK_AUTHORIZATION_EXPIRED';change={param($f) $f.approval.expires='2026-10-17T04:59:30Z'}},
  @{name='future authorization';code='STOCK_AUTHORIZATION_EXPIRED';change={param($f) $f.approval.validFrom='2026-10-17T05:00:30Z'}},
  @{name='old approval schema';code='STOCK_AUTHORIZATION_VERSION';change={param($f) $f.approval.version=1}},
  @{name='case mismatch';code='STOCK_AUTHORIZATION_BINDING';change={param($f) $f.callCase='S06-UPPER'}},
  @{name='network mismatch';code='STOCK_AUTHORIZATION_BINDING';change={param($f) $f.callNetwork='xec-testnet'}},
  @{name='profile mismatch';code='STOCK_AUTHORIZATION_BINDING';change={param($f) $f.callProfile='client-a'}},
  @{name='run binding mismatch';code='STOCK_ATTEMPT_BINDING';change={param($f) $f.ledger.runId='f'*32}},
  @{name='spent cumulative attempt';code='STOCK_ATTEMPT_BINDING';change={param($f) $f.ledger.candidateAttempts=1}},
  @{name='dirty tracked source';code='SOURCE_NOT_CLEAN';change={param($f) $f.git.status=@(' M package.json')}},
  @{name='preserved untracked source';code='SOURCE_NOT_CLEAN';change={param($f) $f.git.status=@('?? powershell')}},
  @{name='absent source Git identity';code='STOCK_GIT_ENTRY_MISSING';change={param($f) $f.gitEntry=$false}}
)
$results = @()
for ($index=0; $index -lt $cases.Count; $index++) {
  $case = $cases[$index]
  $fixture = New-TestFixture ($index+1)
  $script:continuations = 0
  $failure = $null
  $setupComplete = $false
  try {
    & $case.change $fixture
    Save-TestFixture $fixture
    $setupComplete = $true
    $script:gitFixture = $fixture.git
    $verified = Confirm-StockProvenance -AuthorizationPath "$($fixture.lab)\approval.json" `
      -AuthorizationSha256 $fixture.approvalPin -ScriptDirectory $fixture.scriptDirectory `
      -CaseId $fixture.callCase -Network $fixture.callNetwork -Profile $fixture.callProfile -Lab $fixture.lab -Now $now
    $script:continuations++
    Assert-Stock ($verified.provenance.toolingCommit -cne $verified.provenance.packageSourceHead -and
      -not (Test-Path -LiteralPath "$($fixture.root)\.git")) 'POSITIVE_PROVENANCE_INVALID'
  } catch { $failure = $_.Exception.Message }
  $passed = $setupComplete -and $(if ($null -eq $case.code) { $null -eq $failure -and $script:continuations -eq 1 }
    else { $null -ne $failure -and $script:continuations -eq 0 -and $failure -ceq $case.code })
  $results += [ordered]@{name=$case.name;passed=$passed;setupComplete=$setupComplete;expectedError=$case.code
    observedError=$failure;preflightContinuations=$script:continuations;nativeInvocations=0;candidateAttempts=0
    acceptance='UNQUALIFIED';independentVerification='NOT PERFORMED';evidenceRoot=$fixture.lab}
}
Write-TestFile "$EvidenceRoot\results.json" (Test-JsonBytes @{version=2;kind='SYNTHETIC_PROVENANCE_GATE'
  gitCommand='SUBSTITUTED; real Git wrapper and live dispatcher still require integration validation'
  runtime=$PSVersionTable.PSVersion.ToString();cases=$results})
$failed = @($results | Where-Object { -not $_.passed }).Count
Write-Output "Cases=$($results.Count) Passed=$($results.Count-$failed) Failed=$failed; fixtures preserved at $EvidenceRoot"
if ($failed -gt 0) { exit 1 }
