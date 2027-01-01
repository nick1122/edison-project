Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeBin = "node"
If fso.FileExists("C:\Program Files\nodejs\node.exe") Then nodeBin = """C:\Program Files\nodejs\node.exe"""
WshShell.CurrentDirectory = dir
WshShell.Run nodeBin & " """ & Replace(dir, """", """""") & "\server.js""", 0, False
