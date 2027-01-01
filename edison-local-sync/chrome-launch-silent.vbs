' Silent wrapper for Windows Desktop single-account Chrome shortcuts (zero CMD flash)
Function QuoteArg(s)
  Dim i, ch, bs, out
  bs = 0
  out = """"
  For i = 1 To Len(s)
    ch = Mid(s, i, 1)
    If ch = "\" Then
      bs = bs + 1
    ElseIf ch = """" Then
      out = out & String(bs * 2 + 1, "\") & """"
      bs = 0
    Else
      If bs > 0 Then
        out = out & String(bs, "\")
        bs = 0
      End If
      out = out & ch
    End If
  Next
  If bs > 0 Then out = out & String(bs * 2, "\")
  QuoteArg = out & """"
End Function

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeBin = "node"
If fso.FileExists("C:\Program Files\nodejs\node.exe") Then nodeBin = QuoteArg("C:\Program Files\nodejs\node.exe")
args = ""
For i = 0 To WScript.Arguments.Count - 1
  If args <> "" Then args = args & " "
  args = args & QuoteArg(WScript.Arguments(i))
Next
WshShell.CurrentDirectory = dir
WshShell.Run nodeBin & " " & QuoteArg(dir & "\chrome-launcher.js") & " " & args, 0, False
