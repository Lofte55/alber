/**
 * i18n с первого коммита (ТЗ ORG-03). Русский — полный язык пилота. Казахский словарь подключается
 * отдельным файлом; переключатель языка не показывается, пока перевод неполный.
 * Форматы: KZT, ДД.ММ.ГГГГ, 24 ч; хранение в UTC, показ — в часовом поясе объекта/предприятия.
 */
const ru = {
  'app.name': 'ALBER',
  'app.tagline': 'Кабинет предприятия',

  'nav.overview': 'Обзор',
  'nav.tasks': 'Задачи',
  'nav.notifications': 'Уведомления',
  'nav.ops': 'Операции',
  'nav.svh': 'СВХ',
  'nav.rail': 'Тупик',
  'nav.places': 'Места и брони',
  'nav.directory': 'Справочники',
  'nav.clients': 'Клиенты',
  'nav.brokers': 'Брокеры',
  'nav.documents': 'Документы',
  'nav.money': 'Деньги и отчёты',
  'nav.finance': 'Финансы',
  'nav.reports': 'Отчёты',
  'nav.admin': 'Администрирование',
  'nav.settings': 'Настройки',
  'nav.organization': 'Организация',
  'nav.sites': 'Объекты и ресурсы',
  'nav.team': 'Команда',
  'nav.roles': 'Роли и права',
  'nav.audit': 'Журнал действий',
  'nav.profile': 'Профиль и безопасность',
  'nav.onboarding': 'Настройка предприятия',

  'module.SVH': 'СВХ',
  'module.RAIL': 'Ж/д тупик',
  'module.PLACES': 'Места размещения',
  'module.SVH.desc': 'Приём транспорта, партии, документы, таможенные подтверждения, хранение и выдача',
  'module.RAIL.desc': 'Пути, вагоны, заявки подачи/уборки, ежедневная перепись и сверка',
  'module.PLACES.desc': 'Коммерчески управляемые места и зоны размещения, бронирования',

  'resource.TRACK': 'Путь',
  'resource.GATE': 'Ворота',
  'resource.CUSTOMS_ZONE': 'Зона таможенного хранения',
  'resource.COVERED_WAREHOUSE': 'Крытый склад',
  'resource.OPEN_YARD': 'Открытая площадка',
  'resource.PLACE': 'Место',
  'resource.HANDLING_SLOT': 'Окно обработки',

  'party.LEGAL': 'Юрлицо',
  'party.SOLE_PROPRIETOR': 'ИП',
  'party.INDIVIDUAL': 'Физлицо',
  'party.FOREIGN': 'Иностранная компания',

  'doc.POWER_OF_ATTORNEY': 'Доверенность',
  'doc.CONTRACT': 'Договор',
  'doc.REGISTRATION': 'Регистрационный документ',
  'doc.OTHER': 'Другое',
  'doc.PHOTO_FRONT': 'Фото переднего номера',
  'doc.PHOTO_REAR': 'Фото заднего номера',
  'doc.PHOTO_SEAL': 'Фото пломбы',
  'doc.SCAN_BEFORE_PRINT': 'Скан до печати',
  'doc.SCAN_AFTER_PRINT': 'Скан после печати',
  'doc.DT': 'Декларация на товары (ДТ)',
  'doc.ISSUE_ACT': 'Акт выдачи',
  'doc.INSPECTION_ACT': 'Акт осмотра',
  'nav.svh.full': 'СВХ',

  'common.save': 'Сохранить',
  'common.cancel': 'Отмена',
  'common.close': 'Закрыть',
  'common.add': 'Добавить',
  'common.edit': 'Изменить',
  'common.retry': 'Повторить',
  'common.back': 'Назад',
  'common.next': 'Далее',
  'common.loading': 'Загрузка…',
  'common.search': 'Поиск',
  'common.yes': 'Да',
  'common.no': 'Нет',
  'common.active': 'Активен',
  'common.archived': 'В архиве',
  'common.noData': 'Нет данных',
  'common.unsaved': 'Есть несохранённые изменения. Уйти без сохранения?',

  'error.NETWORK': 'Нет соединения с интернетом. Данные не сохранены — проверьте связь и повторите.',
  'error.SERVER_ERROR': 'Ошибка сервера. Повторите попытку.',
  'error.UNAUTHENTICATED': 'Сессия истекла. Войдите снова.',
  'error.FORBIDDEN': 'Недостаточно прав для этого действия',
  'error.NO_ACCESS': 'Нет доступа к этому рабочему пространству',
  'error.RATE_LIMITED': 'Слишком много попыток. Повторите позже.',
  'error.STALE_VERSION': 'Запись уже изменил другой сотрудник. Обновите страницу.',
  'error.VALIDATION': 'Проверьте заполнение полей',
} as const;

export type MsgKey = keyof typeof ru;
const dict: Record<string, string> = ru;

export function t(key: MsgKey | string, vars?: Record<string, string | number>): string {
  let s = dict[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

export const LANGS_COMPLETE = ['ru'] as const; // 'kk' появится после полного перевода

const TZ = 'Asia/Almaty';
export const fmtDate = (v?: string | null, tz = TZ) => (v ? new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(v)) : '—');
export const fmtDateTime = (v?: string | null, tz = TZ) =>
  v ? new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(v)).replace(',', '') : '—';
export const fmtNum = (v: number | string | null | undefined, digits = 0) => (v == null ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits }).format(Number(v)));
export const fmtMoney = (v: number | null | undefined) => (v == null ? '—' : new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'KZT', maximumFractionDigits: 0 }).format(v));
export const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};
