' Usado pelo icone "Robo WhatsApp" da Area de Trabalho — abre o robo (se
' ainda nao estiver rodando) e o painel, SEM mostrar nenhuma janela (nem
' cmd, nem console). Diferente do iniciar.bat, que sempre mostra uma
' janela preta por alguns segundos.
Set fso = CreateObject("Scripting.FileSystemObject")
pasta = fso.GetParentFolderName(WScript.ScriptFullName)
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = pasta

Function PortaRespondendo()
    On Error Resume Next
    Dim http
    Set http = CreateObject("Msxml2.ServerXMLHTTP.6.0")
    http.setTimeouts 400, 400, 400, 400
    http.Open "GET", "http://localhost:3344/status", False
    http.Send
    PortaRespondendo = (Err.Number = 0 And http.Status = 200)
    On Error Goto 0
End Function

' Já rodando (ex.: aberto antes e nunca parado) — só abre o navegador, sem
' reiniciar nada.
If Not PortaRespondendo() Then
    WshShell.Run "cmd /c npm start >> robo.log 2>&1", 0, False
    Dim i
    For i = 1 To 15
        WScript.Sleep 300
        If PortaRespondendo() Then Exit For
    Next
End If

WshShell.Run "http://localhost:3344"
