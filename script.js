'use strict';

const $ = (id) => document.getElementById(id);
const storageKey = 'horizon.locations.v1';
const input = $('city');
const suggestions = $('suggestions');
const forecasts = new Map();
let places = [];
let activeId;
let cities = [];
let chosenCity;
let highlighted = -1;
let searchTimer;
let searchRequest;

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (Array.isArray(saved?.places)) {
    places = saved.places.filter((place) => place && typeof place.id === 'string'
      && typeof place.name === 'string' && Number.isFinite(place.latitude)
      && Number.isFinite(place.longitude));
    activeId = places.find((place) => place.id === saved.activeId)?.id ?? places[0]?.id;
  }
} catch {
  // A fresh session can start even when browser storage is unavailable.
}

function savePlaces() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ places, activeId }));
  } catch {
    // Forecasts remain usable for the current session.
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function getJSON(endpoint, params, signal = AbortSignal.timeout(12000)) {
  const response = await fetch(endpoint + '?' + new URLSearchParams(params), {
    signal,
    cache: 'no-store'
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

function weatherName(code) {
  if (code === 0) return 'Ясно';
  if (code === 1 || code === 2) return 'Переменная облачность';
  if (code === 3) return 'Пасмурно';
  if (code === 45 || code === 48) return 'Туман';
  if (code >= 95) return 'Гроза';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Снег';
  if (code >= 80) return 'Ливень';
  if (code === 56 || code === 57 || code === 66 || code === 67) return 'Ледяные осадки';
  if (code >= 61) return 'Дождь';
  if (code >= 51) return 'Морось';
  return 'Нет данных';
}

function degrees(value) {
  return Number.isFinite(value) ? Math.round(value) + '°' : '—';
}

function renderForecast() {
  const place = places.find((item) => item.id === activeId);
  const entry = forecasts.get(activeId);
  $('location').textContent = place?.name ?? 'Прогноз погоды';
  $('refresh').disabled = places.length === 0 || places.some((item) => !forecasts.get(item.id)?.done);
  $('weather').replaceChildren();
  if (!place) return;
  $('status').textContent = entry?.done
    ? entry.error ?? ''
    : 'Загружаем прогноз…';
  if (!entry?.data) return;

  const { current, daily } = entry.data;
  const now = element('div', '', 'current');
  now.append(element('p', degrees(current.temperature_2m), 'temperature'),
    element('p', weatherName(current.weather_code)));
  const days = element('ul', '', 'days');
  const dateFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  daily.time.slice(0, 3).forEach((date, index) => {
    const day = element('li', '');
    day.append(element('strong', ['Сегодня', 'Завтра', 'Послезавтра'][index]),
      element('span', dateFormat.format(new Date(date + 'T00:00:00Z'))),
      element('span', weatherName(daily.weather_code[index])),
      element('span', 'Мин. ' + degrees(daily.temperature_2m_min[index])
        + ' · Макс. ' + degrees(daily.temperature_2m_max[index])));
    days.append(day);
  });
  $('weather').append(now, days);
}

async function loadForecast(place) {
  const entry = { done: false };
  forecasts.set(place.id, entry);
  renderForecast();
  try {
    const data = await getJSON('https://api.open-meteo.com/v1/forecast', {
      latitude: place.latitude,
      longitude: place.longitude,
      current: 'temperature_2m,weather_code',
      daily: 'weather_code,temperature_2m_min,temperature_2m_max',
      timezone: 'auto',
      forecast_days: 3
    });
    if (!data.current || data.daily?.time?.length < 3
      || !['time', 'weather_code', 'temperature_2m_min', 'temperature_2m_max']
        .every((key) => Array.isArray(data.daily?.[key]) && data.daily[key].length >= 3)) {
      throw new Error('Incomplete forecast');
    }
    entry.data = data;
  } catch {
    entry.error = 'Не удалось получить прогноз. Нажмите «Обновить», чтобы попробовать снова.';
  } finally {
    entry.done = true;
    renderForecast();
  }
}

function renderPlaces() {
  const nav = $('places');
  nav.hidden = !places.length;
  nav.replaceChildren();
  places.forEach((place) => {
    const button = element('button', place.name);
    button.type = 'button';
    if (place.id === activeId) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => {
      activeId = place.id;
      savePlaces();
      renderPlaces();
      renderForecast();
      nav.children[places.indexOf(place)].focus();
    });
    nav.append(button);
  });
  $('form-title').textContent = places.length ? 'Добавить город' : 'Выбрать город';
}

function addPlace(place) {
  places.push(place);
  activeId = place.id;
  savePlaces();
  renderPlaces();
  loadForecast(place);
}

function showSuggestions() {
  suggestions.replaceChildren();
  cities.forEach((city, index) => {
    const option = element('li', city.name);
    option.id = 'suggestion-' + index;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(index === highlighted));
    option.addEventListener('pointerdown', (event) => event.preventDefault());
    option.addEventListener('click', () => selectCity(city));
    suggestions.append(option);
  });
  suggestions.hidden = cities.length === 0;
  input.setAttribute('aria-expanded', String(!suggestions.hidden));
  if (highlighted < 0) {
    input.removeAttribute('aria-activedescendant');
  } else {
    input.setAttribute('aria-activedescendant', 'suggestion-' + highlighted);
    suggestions.children[highlighted].scrollIntoView({ block: 'nearest' });
  }
}

function closeSuggestions() {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  cities = [];
  highlighted = -1;
  showSuggestions();
}

function cityMessage(message, invalid = false) {
  $('city-error').textContent = message;
  input.setAttribute('aria-invalid', String(invalid));
}

function selectCity(city) {
  chosenCity = city;
  input.value = city.name;
  closeSuggestions();
  cityMessage('');
}

function searchCities() {
  closeSuggestions();
  chosenCity = undefined;
  cityMessage('');
  const query = input.value.trim();
  if (query.length < 2) return;
  searchTimer = setTimeout(async () => {
    const request = new AbortController();
    searchRequest = request;
    cityMessage('Ищем города…');
    try {
      const result = await getJSON('https://geocoding-api.open-meteo.com/v1/search',
        { name: query, language: 'ru', count: 15 },
        AbortSignal.any([request.signal, AbortSignal.timeout(12000)]));
      if (request.signal.aborted) return;
      cities = (result.results ?? []).filter((item) => item.feature_code?.startsWith('PPL')
        && Number.isFinite(item.latitude) && Number.isFinite(item.longitude))
        .map((item) => ({
          id: String(item.id),
          name: [...new Set([item.name, item.admin1, item.country].filter(Boolean))].join(', '),
          latitude: item.latitude,
          longitude: item.longitude
        }));
      cityMessage(cities.length ? '' : 'Город не найден. Проверьте название.', !cities.length);
      showSuggestions();
    } catch {
      if (!request.signal.aborted) cityMessage('Поиск недоступен. Повторите ввод.');
    }
  }, 300);
}

input.addEventListener('input', searchCities);
input.addEventListener('focus', () => {
  if (!chosenCity && input.value.trim()) searchCities();
});
input.addEventListener('blur', () => {
  closeSuggestions();
  if ($('city-error').textContent === 'Ищем города…') cityMessage('');
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeSuggestions();
    if ($('city-error').textContent === 'Ищем города…') cityMessage('');
  }
  if (!cities.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    highlighted = highlighted < 0 && step < 0
      ? cities.length - 1
      : (highlighted + step + cities.length) % cities.length;
    showSuggestions();
  }
  if (event.key === 'Enter' && highlighted >= 0) {
    event.preventDefault();
    selectCity(cities[highlighted]);
  }
});

$('city-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!chosenCity) {
    cityMessage('Введите название и выберите город из списка.', true);
    input.focus();
    return;
  }
  if (places.some((place) => place.id === chosenCity.id)) {
    cityMessage('Этот город уже добавлен.', true);
    return;
  }
  addPlace(chosenCity);
  chosenCity = undefined;
  input.value = '';
  cityMessage('');
});

function refreshAll() {
  for (const place of places) loadForecast(place);
}

$('refresh').addEventListener('click', refreshAll);
renderPlaces();

if (places.length) {
  refreshAll();
} else {
  const manual = () => {
    if (!places.length) $('status').textContent = 'Геопозиция недоступна. Выберите город ниже.';
  };
  if (navigator.geolocation) {
    $('status').textContent = 'Запрашиваем доступ к геопозиции…';
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const previousId = activeId;
      addPlace({
        id: 'geo', name: 'Текущее местоположение',
        latitude: coords.latitude, longitude: coords.longitude
      });
      if (previousId) {
        activeId = previousId;
        savePlaces();
        renderPlaces();
        renderForecast();
      }
    }, manual, { timeout: 10000 });
  } else {
    manual();
  }
}