# NewVision

NewVision — Windows-приложение для одновременного просмотра IP-камер Yoosee по RTSP через Radmin VPN. Стек: Rust + Tauri v2, Vanilla JavaScript + Vite и официальный sidecar go2rtc. Тяжёлые Rust-привязки FFmpeg/GStreamer не используются.

## Возможности

- Библиотека камер: название, IPv4/IPv6, RTSP-порт (по умолчанию 554), пароль. RTSP-логин фиксирован — `admin`.
- Для каждой камеры регистрируются два источника: `/onvif2` для сетки (SUB) и `/onvif1` для увеличенного просмотра (HD).
- Отдельное безрамочное окно на каждый выбранный физический монитор.
- Независимая раскладка камер на каждом экране, сохранение и восстановление после перезапуска.
- Автоматический подбор сетки с сохранением пропорции 16:9 и `object-fit: contain`.
- Удаление камеры из сетки не удаляет её из библиотеки.
- Затемнение недоступного видеопотока и повторное подключение каждые 5 секунд.
- Локальные настройки в `config.json` внутри системного каталога конфигурации приложения.
- go2rtc запускается из Rust как Tauri external sidecar через `tauri-plugin-shell`.

## Требования

- Windows 10/11 x64.
- Node.js 22 или новее.
- Rust stable с MSVC toolchain.
- Visual Studio Build Tools с компонентом **Desktop development with C++**.
- WebView2 Runtime.

## Первый запуск и разработка

В PowerShell из корня проекта:

```powershell
npm install
npm run download-go2rtc
npm run icons
npm run tauri dev
```

Скрипт `download-go2rtc` запрашивает последний официальный релиз AlexxIT/go2rtc, скачивает `go2rtc_win64.zip`, сверяет SHA-256 (если digest опубликован), извлекает `go2rtc.exe` и помещает его под именем:

```text
src-tauri/binaries/go2rtc-x86_64-pc-windows-msvc.exe
```

Файл sidecar исключён из Git и не коммитится в репозиторий.

## Иконки приложения

Исходная SVG-иконка хранится в `src-tauri/icons/app-icon.svg`. Команда `npm run icons` генерирует `icon.ico`, PNG-набор и остальные форматы, необходимые Tauri. GitHub Actions выполняет её автоматически перед сборкой.

## Сборка установщика

```powershell
npm run tauri build
```

Установщики NSIS и MSI появятся в `src-tauri/target/release/bundle/`.

## GitHub Actions

Workflow `.github/workflows/build.yml` собирает Windows x64 на `windows-latest` с помощью `tauri-apps/tauri-action@v1`. Перед сборкой он скачивает актуальный Windows x64 релиз go2rtc, проверяет его digest и готовит sidecar под требуемым Tauri target triple.

- Push и pull request с изменениями исходников запускают сборку и сохраняют установщики как workflow artifacts.
- Push тега вида `v0.1.0` создаёт Draft GitHub Release с установщиками.
- `workflow_dispatch` позволяет запустить сборку вручную.

## Видеопотоки

Для камеры с идентификатором `ID` создаются имена:

| Поток | Назначение | Источник |
|---|---|---|
| `cam_ID_low` | SUB — сетка | `rtsp://admin:***@IP:PORT/onvif2` |
| `cam_ID_high` | HD — увеличенный просмотр | `rtsp://admin:***@IP:PORT/onvif1` |

Потоки динамически добавляются и удаляются через REST API go2rtc на `127.0.0.1:1984`. API не слушает интерфейсы Radmin VPN/LAN. В WebView2 загружается официальный `video-stream.js` с локального go2rtc; транспорт — WebRTC с MSE fallback.

**Совместимость кодеков:** для наиболее предсказуемого воспроизведения в WebView2 рекомендуется H.264. Приложение не транскодирует H.265 в H.264.

## Безопасность и диагностика

- RTSP-пароли хранятся в `config.json` в открытом виде в пользовательском каталоге приложения. Не передавайте этот файл третьим лицам; перед промышленным распространением рекомендуется защита Windows DPAPI.
- Убедитесь, что ПК может подключиться к Radmin VPN IP камеры и что RTSP-порт доступен.
- При статусе «Камера не в сети» проверьте IP, порт, пароль и пути RTSP в прошивке Yoosee.
- Если go2rtc не запускается, выполните `npm run download-go2rtc` и проверьте, что sidecar лежит по указанному выше пути.
- Если поток зарегистрирован, но видео чёрное, проверьте кодек камеры и доступность WebRTC/MSE в WebView2.

Версия проекта: **0.1.0**.
