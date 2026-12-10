# 圖層資料夾（layers）

把圖層檔案放進這個資料夾（可以建子資料夾），地圖會**自動偵測並載入**（約 4 秒內），不必重新整理網頁。

- 支援副檔名：`.json`、`.geojson`
- 檔名或資料夾名稱以 `_` 開頭會被略過（可當作「暫時停用」，或存放被引用的原始資料）
- 檔名前面的數字（如 `01_`）決定同一類圖層的排列順序

---

## 一、圖磚圖層（底圖或疊加圖）— `.json`

```json
{
  "name": "我的圖層名稱",
  "type": "raster",
  "group": "overlay",
  "visible": false,
  "opacity": 0.8,
  "description": "滑鼠移到 ⓘ 會顯示的說明",
  "tiles": ["https://example.com/tiles/{z}/{x}/{y}.png"],
  "tileSize": 256,
  "maxzoom": 18,
  "attribution": "資料來源"
}
```

| 欄位 | 說明 |
|---|---|
| `group` | `base` ＝ 底圖（一次只能選一個）；`overlay` ＝ 疊加圖層（可多選、可調透明度） |
| `tiles` | XYZ 圖磚網址，`{z}` 縮放、`{x}` 欄、`{y}` 列（WMTS 常見為 `{z}/{y}/{x}`） |

### 範例：再加一張古地圖（中研院百年歷史地圖）

把 `tiles` 中的 `JM20K_1904` 換成其他圖層代碼即可，例如：

```json
{
  "name": "古地圖：1921 日治地形圖",
  "type": "raster",
  "group": "overlay",
  "opacity": 0.75,
  "tiles": ["https://gis.sinica.edu.tw/tileserver/file-exists.php?img=JM25K_1921-jpg-{z}-{x}-{y}"],
  "attribution": "© 中央研究院人社中心 GIS 專題中心"
}
```

## 二、向量資料圖層 — `.geojson`

直接放入標準 GeoJSON（WGS84 經緯度）檔案即可，點、線、面都支援。

- 頂層可加 `"name": "圖層名稱"`（沒有則使用檔名）
- 每個圖徵的 `properties` 可加 `"color": "#c0392b"` 指定顏色
- 點選圖徵時會顯示其 `properties` 內容（`name` / `名稱` 會當作標題）

也可以用 `.json` 指定樣式：

```json
{
  "name": "客家庄步道",
  "type": "geojson",
  "group": "overlay",
  "visible": true,
  "url": "layers/_data/trail.geojson",
  "style": { "color": "#2e7d32", "lineWidth": 4, "radius": 7, "fillOpacity": 0.3 }
}
```

> 提示：在地圖上「⋯ 資料 → 將圖例存成圖層檔」會把目前所有圖例匯出成 `.geojson` 放到本資料夾。

## 三、3D 圖層

| `type` | 說明 | 主要欄位 |
|---|---|---|
| `terrain` | 3D 地形（DEM） | `tiles`、`encoding`（`terrarium` 或 `mapbox`）、`exaggeration` |
| `buildings3d` | 3D 建物／街景 | `url`（向量圖磚 TileJSON）、`sourceLayer`、`streetView: true` 開啟點選看街景 |
