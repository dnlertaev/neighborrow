# Neighborrow API v1

Базовый путь: `/api/v1`. Все примеры — JSON. URL без завершающего слеша. Для закрытых методов передавайте:

```http
Authorization: Bearer <access>
Content-Type: application/json
```

## Авторизация

`POST /auth/register`:

```json
{
  "email": "neighbor@example.com",
  "password": "Use-your-own-strong-password!",
  "password_repeat": "Use-your-own-strong-password!",
  "first_name": "Sultan",
  "last_name": "Baibolov",
  "phone": "+77001234567"
}
```

`phone` обязателен: строго `+7` и 10 цифр (`^\+7\d{10}$`), иначе `400`. Успех: `201`, профиль из регистрационных полей без пароля. Подтверждение почты не требуется. Следующий запрос — `POST /auth/login` с `email` и `password`. Ответ `200`:

```json
{
  "access": "<access JWT>",
  "user": {
    "id": 1,
    "email": "neighbor@example.com",
    "first_name": "Sultan",
    "last_name": "Baibolov",
    "address": "",
    "phone": "",
    "social_url": "",
    "residential_complex": null,
    "is_resident_verified": false
  }
}
```

Email нормализуется в нижний регистр. Неверные данные входа возвращают `400` с `non_field_errors`, неверный/истёкший JWT — `401`. Доступ ограничивается по частоте: `429`.

Refresh-токен в JSON не возвращается. Login ставит его в cookie `neighborrow_refresh`: `HttpOnly`, `Path=/api/v1/auth/`, `Max-Age` = срок жизни refresh (7 дней), `Secure` и `SameSite` — из `REFRESH_COOKIE_SECURE` / `REFRESH_COOKIE_SAMESITE` (по умолчанию `Secure` при `DJANGO_DEBUG=0`, `SameSite=Lax`). Браузерный клиент отправляет все запросы с `credentials: "include"` (CORS разрешает credentials только для `CORS_ALLOWED_ORIGINS`). Access хранится только в памяти вкладки.

`POST /auth/refresh` (без JWT в Authorization). Браузер шлёт тело `{}` с `Content-Type: application/json` — токен берётся из cookie. Ответ `200`: `{"access": "<access JWT>", "user": {...профиль...}}`; cookie заменяется новым refresh (ротация), использованный refresh больше не действителен. Этот же вызов при загрузке страницы восстанавливает сессию. Без cookie и без тела, а также с недействительным/отозванным токеном — `401` (cookie удаляется). Не-браузерный клиент может передать `{"refresh":"<refresh>"}` в теле; токен в теле имеет приоритет над cookie. Лимит частоты отдельный от входа (`auth_refresh`, 300/час).

Защита от CSRF: если токен взят из cookie, запрос должен иметь `Content-Type: application/json` (HTML-форма такой не отправит, а кросс-сайтовый `fetch` с ним требует CORS preflight, который проходят только `CORS_ALLOWED_ORIGINS`), а заголовок `Origin`, если он есть, должен совпадать с origin самого API или входить в `CORS_ALLOWED_ORIGINS` / `CSRF_TRUSTED_ORIGINS`. Иначе — `403`.

`POST /auth/logout`: access в Authorization и тело `{}` (refresh из cookie) либо `{"refresh":"<refresh>"}`. Токен должен принадлежать текущему пользователю. Отзывает только refresh текущей сессии и удаляет cookie, ответ `204`. Если access истёк, сначала выполните `/auth/refresh` и повторите. Уже выданный access действует до истечения срока (15 минут); logout не является немедленным отзывом access. Refresh действует до 7 дней. Для регулярной очистки истёкших токенов доступна штатная команда `manage.py flushexpiredtokens`.

## Подтверждение ЖК

После регистрации войдите как обычно. Неподтверждённый аккаунт может читать и редактировать свой профиль, но API объявлений и активности вернёт `403`.

`GET /auth/residential-complexes` с JWT возвращает активные ЖК в виде массива `{id,name}`. Код и его хеш не возвращаются.

`POST /auth/residential-complex/verify` с JWT принимает выбранный ЖК и полученный от администратора код:

```json
{"residential_complex": 1, "code": "<код, полученный отдельно>"}
```

Успех `200` возвращает обновлённый профиль с `is_resident_verified: true` и `residential_complex: {id,name}`. Действующий JWT остаётся пригодным; повторный вход не нужен. Неверный код даёт `400`, статус аккаунта не меняется. Попытки ограничены до пяти в час на аккаунт (`429`). Подтверждённый житель может сменить ЖК через тот же endpoint, указав новый ЖК и его код. После смены прежние объявления сохраняются в базе, но скрываются из ленты и по прямому ID; в новом ЖК их нужно опубликовать заново. Поля ЖК и статуса в `PATCH /auth/me` доступны только для чтения.

Администратор создаёт ЖК и задаёт код в `/admin/` → **Residential complexes**. При создании код обязателен, при редактировании пустое поле сохраняет прежний код, новое значение заменяет его. В базе хранится только хеш. Передавайте код жителям вне приложения; не записывайте его в репозиторий или клиентский код.

## Профиль и пароль

`GET /auth/me` возвращает профиль. `PATCH /auth/me` принимает `address`, `phone`, `social_url`. Поля `id`, `email`, `first_name`, `last_name`, `residential_complex` и `is_resident_verified` только для чтения; административные права нельзя изменить через этот API. `phone` нельзя очистить и он должен иметь формат `+7` и 10 цифр, иначе `400` (если поле не передано, оно не меняется). Телефон из профиля отдаётся соседям из того же ЖК через `/contacts`; адрес не публикуется.

`POST /auth/password/change`:

```json
{
  "current_password": "<current password>",
  "new_password": "<new strong password>",
  "new_password_repeat": "<new strong password>"
}
```

После `200` очистите токены и откройте вход. Старые access и refresh больше не принимаются; cookie с refresh удаляется в ответе.

`DELETE /auth/me`: `{"current_password":"<current password>"}`. Ответ `204`, cookie с refresh удаляется. Удаляет текущий аккаунт и его объявления. Требует явного подтверждения пользователя в интерфейсе.

## Категории

`GET /categories` доступен без входа и возвращает массив `{id,name,slug}`. Категории: Tools, Garden, Outdoors, Electronics, Sports, Home & living. Используйте полученные `id`, не закрепляйте номера в интерфейсе.

## Объявления

`POST /listings` требует входа и подтверждённого ЖК:

```json
{
  "type": "offer",
  "title": "Small hammer",
  "description": "A hammer for small projects. Please return it clean.",
  "category": 1,
  "condition": "good",
  "duration": "Up to 2 hours",
  "needed_until": null,
  "available": true,
  "neighborhood": "Almaly, Almaty",
  "latitude": 43.25,
  "longitude": 76.95,
  "image_url": "",
  "contact_social": ""
}
```

Здесь `category: 1` — пример, подставьте фактический ID из `/categories`.

Обязательны `type`, `title`, `description`, `category`, `duration`. Тип: `offer` или `request`. Состояние `condition` (`good`, `like_new`, `any_working`) обязательно только для `offer`; очистить его у предложения через `PATCH` нельзя. У `request` состояния нет: переданное значение не сохраняется, в ответе `condition` — пустая строка. Дата `needed_until` — `YYYY-MM-DD`, не раньше текущей даты; можно `null`. Координаты передаются парой, без них расстояние неизвестно. `image_url` и `contact_social` — HTTP(S)-ссылки, backend их не скачивает. Бинарная загрузка файлов не предусмотрена. Если в профиле владельца нет телефона, создание возвращает `400` с `{"detail": "Add your phone number in your profile before publishing a listing."}`. Поле `contact_phone` устарело: оно принимается для совместимости, но клиент его не отправляет, а `/contacts` его не использует.

Успех `201`. Владелец определяется по JWT; ЖК объявления определяется на сервере по подтверждённому владельцу. Ответ и `GET /listings/{id}` содержат поля объявления, `owner: {id,display_name}`, `category_name`, `mine`, `has_responded`, `created_at`, `updated_at`, `distance_km`. Контакты и точные координаты из ответа исключены. Расстояние — километры или `null`; не показывайте случайное расстояние для записей без координат. Лента, прямой просмотр, подбор, контакты и отклик доступны только подтверждённым жителям того же ЖК. Прямой ID объявления другого ЖК возвращает `404`.

`PATCH /listings/{id}` и `DELETE /listings/{id}` разрешены только владельцу. Другой пользователь получает `403`. Тип существующего объявления менять нельзя: создайте новое. Удаление возвращает `204`. Поля контактов доступны для записи, чтение — через `/contacts`.

### Лента и фильтры

`GET /listings`:

| Параметр | Значение |
| --- | --- |
| `type` | `all`, `offer`, `request` |
| `category` | ID категории |
| `search` | Поиск по названию, описанию и категории; до 200 символов |
| `available` | `true` / `false`; true исключает просроченные объявления; при отсутствии возвращаются оба состояния |
| `mine` | `true` — объявления текущего пользователя, требуется JWT |
| `ordering` | `newest` (по умолчанию), `oldest`, `nearest` |
| `latitude`, `longitude` | Текущие координаты для расчёта расстояния |
| `radius_km` | От 0.1 до 100; требует координат |
| `page` | Номер страницы, начиная с 1 |
| `page_size` | По умолчанию 20, максимум 100 |

`nearest` также требует координат; записи без координат идут последними. Радиус исключает записи с неизвестным расстоянием. Расстояние вычисляется по прямой на сфере, не по автомобильному маршруту. Адрес в профиле не геокодируется.

Пример: `/listings?type=offer&search=hammer&latitude=43.25&longitude=76.95&radius_km=2&ordering=nearest`.

Ответ списков (`listings`, `matches`, `activity`):

```json
{"count": 1, "next": null, "previous": null, "results": []}
```

`results` в реальном ответе содержит найденные записи; в примере массив сокращён.

### Подбор

`GET /listings/{id}/matches` ищет доступные объявления противоположного типа в той же категории, исключает того же владельца и объявления с прошедшим `needed_until`. Совпадения слов в названиях поднимаются выше, затем сортировка по новизне. Это список кандидатов, а не гарантия соответствия конкретной модели предмета. Закрытое или просроченное исходное объявление даёт пустой список. Отклики/принятие не создаются автоматически.

### Связь и отклик

`GET /listings/{id}/contacts` требует JWT. `phone` берётся из профиля владельца объявления, `social_url` — из `contact_social` объявления:

```json
{"owner":{"id":1,"display_name":"Sultan B."},"phone":"+77001234567","social_url":""}
```

Показываются только контакты, явно указанные при публикации этого объявления. Пустые строки означают, что контакты не указаны. Личный телефон профиля не используется как скрытый запасной вариант.

`POST /listings/{id}/interest` — отклик без тела. Для отклика на предложение или запрос нужен телефон в профиле. Без него сервер возвращает `400`, отклик и уведомления не создаются. Первый запрос возвращает `201`, повторный от того же пользователя — `200`, дубль не создаётся:

```json
{"id":1,"listing":1,"created":true}
```

На собственное, недоступное или просроченное объявление откликнуться нельзя (`400`). Отклик создаёт события в активности автора объявления и откликнувшегося пользователя. Сообщение, SMS или email не отправляются.

## Активность

`GET /activity` требует JWT и подтверждённого ЖК; возвращает только события текущего пользователя в его ЖК. Поля: `id`, `actor: {id,display_name}` или `null`, `type`, `listing` (ID или `null` после удаления), `item_title`, `description`, `created_at`.

Типы: `offer_created`, `request_created`, `listing_updated`, `listing_deleted`, `offer_requested`, `request_response`. Даты — ISO 8601 UTC; фронтенд форматирует их под часовой пояс пользователя.

## Подключение текущего фронтенда

1. Задать URL запущенного API и его CORS whitelist. Для HTTPS-сайта API тоже должен использовать HTTPS.
2. Регистрация и вход используют `/auth/register` и `/auth/login`; регистрация отправляет `password_repeat`.
3. После входа проверять `is_resident_verified`. Если он ложный, загрузить `/auth/residential-complexes` и показать форму кода; успешный `/auth/residential-complex/verify` обновляет профиль в текущей сессии. Обычные изменения профиля отправлять `PATCH /auth/me`.
4. Только после подтверждения загружать категории и объявления через API. Названия пользователя брать из `owner.display_name`; condition отображать по словарю. В UI `All` соответствует `type=all`.
5. Создание/редактирование форм: `POST`/`PATCH /listings`; недоступность — `PATCH {"available":false}`; свои записи — `mine=true`.
6. Действие «Контакты» вызывает `/contacts`. Отдельный чат не требуется. Кнопка отклика вызывает `/interest`.
7. Заменить демонстрационную таблицу результатом `/activity`, подбор — `/matches`.
8. При `401` один раз вызвать `/auth/refresh` (по cookie) и повторить запрос; если refresh отклонён — очистить сессию и открыть вход. При `403`, `400`, `429` показывать соответствующую ошибку без автоматического повторения.
9. Токены не передавать в URL, не логировать и не хранить в localStorage/sessionStorage. Access держится в памяти вкладки, refresh — только в httpOnly cookie; при загрузке страницы сессия восстанавливается через `/auth/refresh`.

Локальный фронтенд подключён к этому API. `has_responded` показывает, откликнулся ли текущий пользователь; оно вычисляется по базе и не зависит от состояния вкладки.

## Документация используемых механизмов

- [DRF: object permissions](https://www.django-rest-framework.org/api-guide/permissions/) — права владельца и отдельная проверка создания.
- [Simple JWT: settings](https://django-rest-framework-simplejwt.readthedocs.io/en/latest/settings.html) — rotation, blacklist и проверка пароля в JWT.
- [django-cors-headers](https://github.com/adamchainz/django-cors-headers) — список разрешённых origins.
