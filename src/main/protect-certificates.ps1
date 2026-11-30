param([Parameter(Mandatory = $true)][string]$CertificateDirectory)
$ErrorActionPreference = 'Stop'
$userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$systemSid = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$directory = Get-Item -LiteralPath $CertificateDirectory -Force
if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Certificate storage must be a regular directory.'
}
$items = @($directory) + @(Get-ChildItem -LiteralPath $directory.FullName -Force)
foreach ($item in $items) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($item.PSIsContainer -and $item.FullName -ne $directory.FullName)) {
        throw 'Unexpected link or subdirectory in certificate storage.'
    }
    if ($item.PSIsContainer) {
        $acl = [System.Security.AccessControl.DirectorySecurity]::new()
        $inheritance = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    } else {
        $acl = [System.Security.AccessControl.FileSecurity]::new()
        $inheritance = [System.Security.AccessControl.InheritanceFlags]::None
    }
    $allowedSids = @($userSid)
    if ($userSid.Value -ne $systemSid.Value) { $allowedSids += $systemSid }
    $acl.SetOwner($userSid)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in $allowedSids) {
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
            $sid, [System.Security.AccessControl.FileSystemRights]::FullControl,
            $inheritance, [System.Security.AccessControl.PropagationFlags]::None,
            [System.Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    # Persist only the modified owner and DACL, without requesting SACL privileges.
    $item.SetAccessControl($acl)
    $verified = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]'Access, Owner')
    $rules = @($verified.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    if (-not $verified.AreAccessRulesProtected -or $rules.Count -ne $allowedSids.Count -or
        $verified.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $userSid.Value) {
        throw 'Certificate permissions could not be verified.'
    }
    $allowedValues = @($allowedSids | ForEach-Object { $_.Value })
    foreach ($rule in $rules) {
        if ($rule.IdentityReference.Value -notin $allowedValues -or
            $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl') {
            throw 'Unexpected access to certificate storage.'
        }
    }
}
