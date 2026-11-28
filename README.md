# Smart Plug IoT – Application web de supervision

Couche **Application** du projet *Smart Plug* (ISET Tozeur, 2026/2027) : interface entre le système IoT et l'utilisateur.

## Fonctionnalités
- Mesures en temps réel (puissance, tension, courant, température) via WebSocket
- Suivi de la consommation (kWh du jour, coût estimé)
- Historique (1 h / 24 h / 7 jours) stocké en SQLite
- Alertes et notifications (surtension, surintensité, surchauffe, consommation inhabituelle)
- Contrôle à distance du relais ON/OFF + mise en sécurité automatique (courant, température)
- Deux modes : **simulation** (par défaut, sans matériel) ou **MQTT** (ESP32 réel)

## Architecture
```
ESP32 ──MQTT──> Broker Mosquitto ──> server.js (Node/Express) ──WebSocket──> Navigateur
                                         └── SQLite (data/smartplug.db)
```

## Prérequis (Fedora)
```bash
sudo dnf install -y nodejs npm git gcc-c++ make python3
node -v   # >= 20
```

## Démarrage (mode simulation)
```bash
cd app_IOT
npm install
npm start
```
Ouvrir http://localhost:3000

### Tests de visualisation
1. Les valeurs et le graphique « Puissance » se mettent à jour chaque seconde.
2. Cliquer sur l'interrupteur : la puissance tombe à 0 W, puis remonte.
3. Dérouler « Tester les alertes » : chaque bouton déclenche une anomalie de 8 s → notification + ligne dans la liste.
   *Surintensité* et *Surchauffe* coupent automatiquement la prise.
4. Changer la période (1 h / 24 h / 7 jours) et la grandeur de l'historique (les données s'accumulent au fil du temps).
5. Test API : 
```bash
curl localhost:3000/api/state
curl -X POST localhost:3000/api/relay -H 'Content-Type: application/json' -d '{"on":false}'
```

## Mode MQTT (matériel réel)
```bash
sudo dnf install -y mosquitto && sudo systemctl enable --now mosquitto
cp .env.example .env     # puis renseigner MQTT_URL=mqtt://localhost:1883
node --env-file=.env server.js
```
- L'ESP32 publie sur `smartplug/1/telemetry` : `{"v":230.1,"i":0.62,"p":142.5,"e":12.345,"t":41.2}` (V, A, W, kWh, °C)
- L'application publie les commandes sur `smartplug/1/cmd` : `ON` ou `OFF`
- Test sans ESP32 : `mosquitto_pub -t smartplug/1/telemetry -m '{"v":230,"i":1,"p":230,"e":1,"t":40}'`

## Configuration (variables d'environnement)
| Variable | Défaut | Rôle |
|---|---|---|
| PORT | 3000 | Port HTTP |
| MQTT_URL | (vide) | Vide = simulation |
| MQTT_TOPIC | smartplug/1 | Préfixe des topics |
| AUTH_USER / AUTH_PASS | (vide) | Active l'authentification Basic |
| TARIF | 0.25 | Prix du kWh (TND) |

Seuils d'alerte : modifiables dans `server.js` (`LIMITS`).
En production, utiliser HTTPS/TLS (reverse proxy) comme indiqué dans la présentation.

## Auteur
Yahya Ben Mahmoud – ISET Tozeur
