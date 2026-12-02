# 미슈

미슈(Miss You)는 홈의 다음 만남 카운트다운, 날짜별 캘린더, 브랜드별 테마와 알림을 제공하는 PWA입니다. 채팅 탭은 현재 비워 두었습니다.

## 프로젝트 구조

- `apps/misu/`, `apps/milli/`, `apps/mates/`: 각 모드의 독립 HTML, CSS, JavaScript, 서비스 워커
- `dmddo.html`: 기존 주소를 각 독립 앱으로 연결하는 호환 라우터
- `assets/brand/`: 미슈·밀리·메이츠 앱 아이콘
- `manifests/`: 각 브랜드의 PWA 설정
- `functions/`, `firestore.rules`: Firebase 백엔드와 접근 규칙
- `experiments/`: 앱 배포에 포함되지 않는 별도 실험 코드

캘린더에서 약속을 제안하면 메모를 함께 남길 수 있고, 참여자가 수락하거나 날짜·시간·장소·메모를 조율해 되돌려 보낼 수 있습니다. 그룹에서는 참여자 한 명이 수락하면 확정 일정으로 저장됩니다. 내 일정 알리기는 시작·종료 날짜와 시간, 메모를 입력해 공유 캘린더에 바로 표시할 수 있습니다.

## 브랜드 공간

상단 앱 메뉴에서 미슈(연인), 밀리(가족), 메이츠(친구)를 전환할 수 있습니다. 각 공간은 `apps/misu/`, `apps/milli/`, `apps/mates/`의 독립된 프론트엔드와 개별 PWA 이름·아이콘으로 동작합니다. 한 모드의 화면·스타일·프론트엔드 동작 변경은 다른 모드 파일에 전파되지 않습니다. 기기 저장 데이터와 Firebase 연결·일정도 모드별로 분리됩니다.

미슈는 기존처럼 1:1로 연결됩니다. 밀리는 계정당 가족 그룹 하나, 메이츠는 여러 친구 그룹에 참여할 수 있습니다. 밀리와 메이츠 그룹은 최대 20명이며, 그룹 초대 코드는 24시간 동안 여러 명이 사용할 수 있습니다. 메이츠의 로컬 캘린더 데이터도 활성 그룹별로 분리됩니다. Firebase Functions는 세 모드가 공유하며, `appMode`에 따라 알림 문구와 데이터 공간을 구분합니다. 기존 미슈의 저장 데이터와 연결 정보는 그대로 유지됩니다. 변경 사항을 Firebase에 적용하려면 Functions와 Firestore 규칙을 배포하세요.

## 서비스 설정

그룹 간 동기화와 앱이 닫혀 있을 때의 푸시 알림에는 Firebase 프로젝트가 필요합니다. 대중교통 예상 시간에는 Google Maps Platform 설정이 필요합니다.

1. Firebase 프로젝트에서 **Anonymous Authentication**, **Cloud Firestore**, **Cloud Messaging**을 활성화합니다.
2. `firebase-config.example.js`를 복사해 `firebase-config.js`를 만들고, Firebase 웹 앱 설정과 Web Push 인증서의 공개 VAPID 키를 채웁니다.
3. Google Cloud에서 **Maps JavaScript API**와 **Routes API**를 활성화하고 결제/사용량 한도를 설정합니다. API 키는 웹사이트 HTTP referrer와 필요한 API로 제한한 뒤 `firebase-config.js`에 넣습니다.
4. Firebase CLI를 설치하고 프로젝트를 선택한 뒤 배포합니다.

```sh
cp firebase-config.example.js firebase-config.js
npm install -g firebase-tools
firebase login
firebase use --add
npm --prefix functions install
firebase deploy
```

Cloud Functions와 Google Maps Platform은 사용량에 따라 과금될 수 있습니다. Firebase 웹 설정과 Maps 브라우저 키는 웹에 노출되는 값이므로 API 및 도메인 제한을 설정하세요. 서비스 계정 키나 비공개 서버 키는 브라우저에 넣지 마세요.

## 휴대폰 설치

배포된 HTTPS 주소를 휴대폰 브라우저에서 열어 홈 화면에 추가합니다. iPhone의 백그라운드 푸시는 iOS/iPadOS 16.4 이상에서 홈 화면에 설치된 웹 앱과 알림 권한이 필요합니다.

위치는 사용자가 이동 시간 확인 버튼을 눌렀을 때만 요청합니다. 현재 위치는 저장하지 않지만, 대중교통 경로 계산을 위해 Google Maps로 전송됩니다. 캘린더 약속과 일정은 해당 모드의 Firebase 공간에 저장됩니다. 채팅 탭은 현재 비워 두었습니다.

## 로컬 미리보기

Firebase 설정 없이도 약속 날짜와 장소를 이 기기에 저장하고 카운트다운 UI를 확인할 수 있습니다. 서비스 워커와 푸시는 `file://`에서 동작하지 않으므로 HTTPS 호스팅 또는 localhost에서 확인하세요.
