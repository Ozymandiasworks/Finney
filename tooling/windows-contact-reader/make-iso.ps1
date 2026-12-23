param([string]$Stage=(Join-Path $PSScriptRoot 'disc'), [string]$Iso=(Join-Path $PSScriptRoot 'finney-exchange.iso'),
      [string]$VolumeName='FINNEY_EXCHANGE', [switch]$Udf)
$ErrorActionPreference="Stop"
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class A1RemediationIsoWriter {
    public static void Write(string path, object imageStream, int blockSize, int totalBlocks) {
        var stream = (IStream)imageStream;
        var buffer = new byte[blockSize];
        var countPointer = Marshal.AllocCoTaskMem(sizeof(int));
        try {
            using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                for (int block = 0; block < totalBlocks; block++) {
                    Marshal.WriteInt32(countPointer, 0);
                    stream.Read(buffer, blockSize, countPointer);
                    if (Marshal.ReadInt32(countPointer) != blockSize) throw new EndOfStreamException("ISO image stream ended early.");
                    output.Write(buffer, 0, blockSize);
                }
            }
        } finally {
            Marshal.FreeCoTaskMem(countPointer);
        }
    }
}
'@
$image = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$image.ChooseImageDefaultsForMediaType(12)
$image.FileSystemsToCreate = if ($Udf) { 4 } else { 3 }
$image.VolumeName = $VolumeName
$image.Root.AddTree($stage, $false)
$result = $image.CreateResultImage()
[A1RemediationIsoWriter]::Write($iso, $result.ImageStream, $result.BlockSize, $result.TotalBlocks)
