#!/usr/bin/env bash
# Ajusta o projeto iOS gerado pelo "npx cap add ios" (roda no Mac do GitHub Actions).
# Uso: APPLE_TEAM_ID=XXXX BUILD_NUMBER=12 APP_VERSION=1.0.0 bash scripts/patch-ios.sh
set -euo pipefail
cd "$(dirname "$0")/.."

APP_DIR="ios/App/App"
PLIST="$APP_DIR/Info.plist"
PBX="ios/App/App.xcodeproj/project.pbxproj"
PB=/usr/libexec/PlistBuddy

set_plist() { # chave tipo valor
  $PB -c "Delete :$1" "$PLIST" >/dev/null 2>&1 || true
  $PB -c "Add :$1 $2 $3" "$PLIST"
}

# --- Info.plist ---
set_plist CFBundleDisplayName string "The Bag Room"
set_plist ITSAppUsesNonExemptEncryption bool false
set_plist UIUserInterfaceStyle string "Light"
set_plist NSCameraUsageDescription string "A The Bag Room usa a câmera para você fotografar seus documentos no cadastro de locação."
set_plist NSPhotoLibraryUsageDescription string "A The Bag Room acessa suas fotos para você anexar documentos no cadastro de locação."
# só iPhone, em pé
$PB -c "Delete :UISupportedInterfaceOrientations" "$PLIST" >/dev/null 2>&1 || true
$PB -c "Add :UISupportedInterfaceOrientations array" "$PLIST"
$PB -c "Add :UISupportedInterfaceOrientations:0 string UIInterfaceOrientationPortrait" "$PLIST"

# --- Build settings (equipe Apple, versão, só iPhone) ---
if [ -n "${APPLE_TEAM_ID:-}" ]; then
  sed -i '' "s/CODE_SIGN_STYLE = Automatic;/CODE_SIGN_STYLE = Automatic; DEVELOPMENT_TEAM = ${APPLE_TEAM_ID};/g" "$PBX"
fi
sed -i '' "s/MARKETING_VERSION = [^;]*;/MARKETING_VERSION = ${APP_VERSION:-1.0.0};/g" "$PBX"
sed -i '' "s/CURRENT_PROJECT_VERSION = [^;]*;/CURRENT_PROJECT_VERSION = ${BUILD_NUMBER:-1};/g" "$PBX"
sed -i '' 's/TARGETED_DEVICE_FAMILY = "1,2";/TARGETED_DEVICE_FAMILY = 1;/g' "$PBX"

# --- Ícone e splash: redimensiona nossas imagens para o tamanho de cada arquivo do template ---
resize_into() { # origem pasta
  local src="$1" dir="$2"
  for f in "$dir"/*.png; do
    [ -e "$f" ] || continue
    local w h
    w=$(sips -g pixelWidth "$f" | awk '/pixelWidth/ {print $2}')
    h=$(sips -g pixelHeight "$f" | awk '/pixelHeight/ {print $2}')
    sips -s format png -z "$h" "$w" "$src" --out "$f" >/dev/null
    echo "atualizado: $f (${w}x${h})"
  done
}
resize_into resources/icon.png "$APP_DIR/Assets.xcassets/AppIcon.appiconset"
resize_into resources/splash.png "$APP_DIR/Assets.xcassets/Splash.imageset"

echo "Projeto iOS ajustado."
