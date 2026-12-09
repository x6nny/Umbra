; Umbra (GPUI) installer, built with Inno Setup 6 (https://jrsoftware.org/isinfo.php).
; "Build Installer.bat" passes the version: ISCC /DAppVersion=0.1.0 installer\umbra.iss
;
; Updates: Umbra downloads the next Umbra-GPUI-Setup-x.y.z.exe from GitHub Releases and runs it
; with /SILENT /SUPPRESSMSGBOXES /update /DIR="<this install>"; it replaces the files and starts
; Umbra again.

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{6C2B1E4F-9A1D-4C7B-8E2A-5B1D0F7A9C31}
AppName=Umbra
AppVersion={#AppVersion}
AppVerName=Umbra {#AppVersion}
AppPublisher=Umbra
AppPublisherURL=https://github.com/x6nny/UmbraRust
DefaultDirName={localappdata}\Programs\Umbra GPUI
DefaultGroupName=Umbra
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..\dist
OutputBaseFilename=Umbra-GPUI-Setup-{#AppVersion}
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\umbra.exe
UninstallDisplayName=Umbra
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "explorer"; Description: "Add ""Open with Umbra"" to folder and file menus in Explorer"; GroupDescription: "Explorer:"; Flags: unchecked

[Files]
Source: "..\target\release\umbra.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion isreadme skipifsourcedoesntexist

[Icons]
Name: "{autoprograms}\Umbra"; Filename: "{app}\umbra.exe"
Name: "{autodesktop}\Umbra"; Filename: "{app}\umbra.exe"; Tasks: desktopicon

[Registry]
; "Open with Umbra" on folders, the background of a folder, and files.
Root: HKCU; Subkey: "Software\Classes\Directory\shell\Umbra"; ValueType: string; ValueData: "Open with Umbra"; Flags: uninsdeletekey; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\Directory\shell\Umbra"; ValueName: "Icon"; ValueType: string; ValueData: "{app}\umbra.exe"; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\Directory\shell\Umbra\command"; ValueType: string; ValueData: """{app}\umbra.exe"" ""%V"""; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\Umbra"; ValueType: string; ValueData: "Open with Umbra"; Flags: uninsdeletekey; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\Umbra"; ValueName: "Icon"; ValueType: string; ValueData: "{app}\umbra.exe"; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\Umbra\command"; ValueType: string; ValueData: """{app}\umbra.exe"" ""%V"""; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\Umbra"; ValueType: string; ValueData: "Open with Umbra"; Flags: uninsdeletekey; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\Umbra"; ValueName: "Icon"; ValueType: string; ValueData: "{app}\umbra.exe"; Tasks: explorer
Root: HKCU; Subkey: "Software\Classes\*\shell\Umbra\command"; ValueType: string; ValueData: """{app}\umbra.exe"" ""%1"""; Tasks: explorer

[Run]
; After a normal install: offer to start Umbra. After an update (/update): start it again.
Filename: "{app}\umbra.exe"; Description: "{cm:LaunchProgram,Umbra}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\umbra.exe"; Flags: nowait; Check: IsUpdate

[Code]
function IsUpdate: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/update') = 0 then
      Result := True;
end;
