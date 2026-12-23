' Runs sync-mdb.js without a window (for the scheduled task that runs as the logged-in user).
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
q = Chr(34)
cmd = "cmd.exe /c " & q & q & WScript.Arguments(0) & q & " --disable-warning=ExperimentalWarning " & q & root & "\scripts\sync-mdb.js" & q & " >> " & q & root & "\logs\sync.log" & q & " 2>&1" & q
WScript.Quit CreateObject("WScript.Shell").Run(cmd, 0, True)
