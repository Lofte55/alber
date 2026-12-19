-- Правки по замечаниям владельца 19.12.2026.
-- 1. Постоянный клиент: отметка в карточке, ставит менеджер. На схеме путей вагоны постоянных клиентов — жирной рамкой.
ALTER TABLE clients ADD COLUMN is_regular boolean NOT NULL DEFAULT false;
-- 2. Схема пути по участкам: текстовая разметка «2 Заход; весы; 5 Зона СВХ; 1 Пандус; стрелка; 1 Контейнерная площадка; 16».
--    Числа — места под вагоны, «весы» и «стрелка» — отметки без мест. Если разметка задана, ёмкость пути = сумма мест.
--    branch_of_id — путь, от которого этот отходит (после стрелки).
ALTER TABLE resources ADD COLUMN layout text;
ALTER TABLE resources ADD COLUMN branch_of_id uuid REFERENCES resources(id);
