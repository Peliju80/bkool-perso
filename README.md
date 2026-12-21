# Bkool Perso

Appli web pour piloter le **Bkool Smart Bike** (« BkoolFBike ») depuis Chrome sur Android, en Bluetooth,
depuis que les applis Bkool ne fonctionnent plus.

- Niveaux 1-20 (pente simulée), mode ERG (watts fixes), résistance en %
- Séance démarrée au pédalage ou par le minuteur, sauvegardée en continu, enregistrée toute seule à la fin
- Minuteur, séances à courbe de puissance (modifiables), parcours avec profil de pente
- Chrono et minuteur calés sur l'horloge (temps rattrapé si Chrome endort l'appli), fenêtre flottante
- Calories et équivalent en pas à pied (selon poids et taille)
- Synchronisation téléphone ↔ PC par le dépôt GitHub privé `bkool-seances` (clé d'accès collée dans l'appli)
- Progrès : meilleure puissance 20 min, watts par kilo, minutes par semaine, séance « Test 20 min »
- Bilan des séances, export Strava (fichier TCX : watts, cadence, distance), mode démo sans vélo

Protocole : pages ANT+ FE-C de 8 octets écrites sur `f03ee002-4910-473c-be46-960948c2f59c`
(octet 1 = `0x25`), watts sur Cycling Power `0x2A63`, cadence sur `f03ee006`.
Merci au projet [bkool-control](https://github.com/Agusfm84/bkool-control) qui a documenté ces échanges.

⚠️ Ne jamais mettre à jour le firmware du vélo avec un outil Bkool/Zycle.

Tester sur PC : `PORT=8097 node serve.mjs` puis http://localhost:8097 (bouton « Essayer sans vélo »).
Tests : `node tests/protocol.test.mjs` et `node tests/sync.test.mjs`.
