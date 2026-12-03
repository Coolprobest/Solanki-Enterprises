#define MyAppName "SOLANKI ENTERPRISES Billing"
#define MyAppVersion "1.1.0"
#define MyPublisher "SOLANKI ENTERPRISES"
#define MyVbsName "Launch-Solanki-Enterprises.vbs"
[Setup]
AppId={{A61C6D14-3B75-4F48-A2D2-0E4B6D6F6E91}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyPublisher}
DefaultDirName={localappdata}\Programs\Solanki Enterprises Billing
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
MinVersion=10.0.10240
OutputDir=output
OutputBaseFilename=Solanki-Enterprises-Setup-x64
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName}
Uninstallable=yes
CloseApplications=yes
RestartApplications=no
[Dirs]
Name: "{localappdata}\SOLANKI ENTERPRISES\data\backups"; Flags: uninsneveruninstall
[Files]
Source: "payload\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{autodesktop}\Solanki Enterprises Billing"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyVbsName}"""; WorkingDir: "{app}"
Name: "{autoprograms}\SOLANKI ENTERPRISES Billing"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyVbsName}"""; WorkingDir: "{app}"
Name: "{autoprograms}\Uninstall SOLANKI ENTERPRISES Billing"; Filename: "{uninstallexe}"
[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyVbsName}"""; Description: "Launch SOLANKI ENTERPRISES Billing"; Flags: postinstall nowait skipifsilent
