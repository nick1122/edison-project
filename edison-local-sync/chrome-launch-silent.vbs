' Silent wrapper for Windows Desktop single-account Chrome shortcuts (zero CMD flash)
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeBin = "node"
If fso.FileExists("C:\Program Files\nodejs\node.exe") Then nodeBin = """C:\Program Files\nodejs\node.exe"""
args = ""
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If InStr(a, " ") > 0 Then a = """" & a & """"
  If args <> "" Then args = args & " "
  args = args & a
Next
WshShell.CurrentDirectory = dir
WshShell.Run nodeBin & " """ & dir & "\chrome-launcher.js"" " & args, 0, False
