# NewVision

NewVision — приложение для одновременного просмотра IP-камер Yoosee по RTSP через Radmin VPN на **Windows и Linux x86_64**. Стек: Rust + Tauri v2, Vanilla JavaScript + Vite и официальный sidecar go2rtc.

## Возможности

- Библиотека камер: название, IPv4/IPv6, RTSP-порт (по умолчанию 554), пароль. RTSP-логин фиксирован — `admin`.
- Для каждой камеры регистрируются два источника: `/onvif2` (SUB) и `/onvif1` (HD); поток выбирается отдельно в каждой плитке.
- На выбранном физическом мониторе сразу открывается полноэкранное безрамочное окно без общей панели управления.
- Камеры выбираются в диалоге при включении монитора; можно отметить устройства по отдельности или выбрать целую группу.
- Независимая раскладка и качество потока для каждого монитора, сохранение и восстановление после перезапуска.
- Библиотека поддерживает пользовательские группы, переименование групп и перетаскивание камер мышью для перемещения и сортировки.
- Физические дисплеи можно переименовывать; команда определения дисплеев временно показывает подпись в правом нижнем углу каждого экрана. В Linux под Wayland подписи создаются через `wlr-layer-shell` и привязываются к соответствующим выходам дисплея; в X11 и Windows сохраняется оконный механизм Tauri.
- Удаление камеры из сетки не удаляет её из библиотеки.
- Затемнение недоступного видеопотока и повторное подключение каждые 5 секунд.
- Локальные настройки в `config.json` внутри системного каталога конфигурации приложения.
- go2rtc запускается из Rust как Tauri external sidecar через `tauri-plugin-shell`.

## Поддерживаемые системы

- **Windows:** Windows 10/11 x64, WebView2 Runtime.
- **Linux:** x86_64; AppImage собирается на Ubuntu 22.04. Ubuntu 22.04+ и Debian 12+ — рекомендуемая базовая совместимость. На некоторых дистрибутивах для запуска может потребоваться системный WebKitGTK 4.1.
- AppImage рассчитан на Linux x86_64; ARM64-сборка пока не выпускается.

## Разработка в Windows

Требуются Node.js 22+, Rust stable с MSVC toolchain и Visual Studio Build Tools с компонентом **Desktop development with C++**.

В PowerShell из корня проекта:

```powershell
npm install
npm run download-go2rtc
npm run icons
npm run tauri dev
```

Скрипт `download-go2rtc` загружает официальный Windows x64 sidecar и помещает его в `src-tauri/binaries/go2rtc-x86_64-pc-windows-msvc.exe`.

## Разработка в Linux

Пакеты для Ubuntu/Debian:

```bash
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file jq \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf xdg-utils
```

Node.js 22+ и Rust stable должны быть установлены отдельно. Затем из корня проекта:

```bash
npm install
npm run download-go2rtc:linux
npm run icons
npm run tauri dev
```

Linux-скрипт скачивает официальный `go2rtc_linux_amd64`, проверяет SHA-256 по метаданным GitHub Release и сохраняет бинарник как `src-tauri/binaries/go2rtc-x86_64-unknown-linux-gnu`. Для меток дисплеев в Wayland используется отдельный режим запуска того же исполняемого файла с `smithay-client-toolkit`; сопоставление мониторов выполняется по connector-имени, описанию EDID и модели выхода. Отдельный sidecar не требуется. Нужен композитор с поддержкой `zwlr_layer_shell_v1` и установленный системный шрифт (например, DejaVu Sans).

## Сборка

### Windows

```powershell
npm run tauri build
```

Установщики NSIS и MSI появятся в `src-tauri/target/release/bundle/`.

### Linux AppImage

```bash
npm run tauri build -- --bundles appimage
```

Готовый файл появится в `src-tauri/target/release/bundle/appimage/`. Для запуска:

```bash
chmod +x NewVision_*.AppImage
./NewVision_*.AppImage
```

AppImage настраивается с включением мультимедийного фреймворка GStreamer, который нужен WebKit для воспроизведения потоков. Для большей совместимости с более старыми Linux-системами сборка выполняется на Ubuntu 22.04: минимальная версия glibc базовой системы влияет на совместимость AppImage.

## GitHub Actions

Workflow `.github/workflows/build.yml` собирает Windows x64 (NSIS/MSI) и Linux x86_64 (AppImage).

- Push и pull request с изменениями исходников запускают обе сборки; установщики и AppImage сохраняются как workflow artifacts.
- Push тега вида `v0.1.7` создаёт Draft GitHub Release с Windows-установщиками и Linux AppImage.
- `workflow_dispatch` позволяет запустить сборку вручную.

Linux sidecar скачивается из официального релиза AlexxIT/go2rtc и проверяется по SHA-256 до включения в приложение. Бинарные sidecar-файлы не хранятся в Git.

## Иконки приложения

Исходная SVG-иконка хранится в `src-tauri/icons/app-icon.svg`. Команда `npm run icons` генерирует PNG-иконки для Linux, а также ICO и остальные форматы, необходимые Tauri.

## Видеопотоки

Для камеры с идентификатором `ID` создаются имена:

| Поток | Назначение | Источник |
|---|---|---|
| `cam_ID_low` | SUB — сетка | `rtsp://admin:***@IP:PORT/onvif2` |
| `cam_ID_high` | HD — увеличенный просмотр | `rtsp://admin:***@IP:PORT/onvif1` |

Потоки динамически добавляются и удаляются через REST API go2rtc на `127.0.0.1:1984`. API не слушает интерфейсы Radmin VPN/LAN. В WebView загружается официальный `video-stream.js` с локального go2rtc; транспорт — WebRTC с MSE fallback.

**Совместимость кодеков:** для наиболее предсказуемого воспроизведения в WebView рекомендуется H.264. Приложение не транскодирует H.265 в H.264.

## Безопасность и диагностика

- RTSP-пароли хранятся в `config.json` в открытом виде в пользовательском каталоге приложения. Не передавайте этот файл третьим лицам; перед промышленным распространением рекомендуется защита средствами ОС.
- Убедитесь, что ПК может подключиться к Radmin VPN IP камеры и что RTSP-порт доступен.
- При статусе «Камера не в сети» проверьте IP, порт, пароль и пути RTSP в прошивке Yoosee.
- Если go2rtc не запускается, повторно выполните соответствующую команду загрузки sidecar и проверьте его наличие в `src-tauri/binaries/`.
- Если поток зарегистрирован, но видео чёрное, проверьте кодек камеры и доступность WebRTC/MSE в системном WebView.

Версия проекта: **0.1.7**.
