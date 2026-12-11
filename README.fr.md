[English](README.md) | Français | [Deutsch](README.de.md) | [Español](README.es.md) | [Italiano](README.it.md)

# ShrinkVideo

Application multiplateforme réalisée en **Rust** et **Tauri** pour compresser vos vidéos volumineuses (2 Go+ en 4K ou formats lourds) vers des fichiers MP4 de quelques dizaines ou centaines de Mo, adaptés à l'envoi et l'encodage sur **POD**.

- **Auteur :** Philippe BAQUÉ (`philippe@baque.fr`)
- **Version :** `0.3.2`
- **Date de création :** `2026-12-11`

## Fonctionnalités

- Analyse automatique de la vidéo source (taille, définition, durée, images/s, codecs, débit).
- Proposition de plusieurs tailles cibles (par ex. `25 Mo`, `50 Mo`, `100 Mo`, `250 Mo`, `500 Mo`) et saisie d'une taille personnalisée en Mo.
- Génération à la demande d'un aperçu d'environ 20 secondes uniquement pour la taille sélectionnée (aucun encodage inutile au chargement), avec lecture alternée fluide entre Compressée (à gauche) et Originale (à droite) avant l'encodage complet.
- Encodage MP4 H.264 (`yuv420p`) + AAC avec `+faststart` en 2 passes pour une taille précise et une lecture immédiate sur POD.
- Détection automatique de nouvelle version avec fenêtre proposant d'ouvrir le lien de téléchargement et de quitter l'application.
- Interface multilingue (Français, Anglais, Allemand, Espagnol, Italien) avec bouton d'aide intégré.

## Téléchargements

Les installateurs sont disponibles sur [GitHub Releases](https://github.com/philippebaque/ShrinkVideo/releases) :

- **macOS** (Universel Apple Silicon + Intel) : `.dmg` ou via Homebrew :
  ```bash
  brew install --cask --no-quarantine philippebaque/tap/shrinkvideo
  ```
- **Windows** (x64) : `.msi`, `.exe` et `.zip` portable (FFmpeg inclus).
- **Linux** (x64) : `.AppImage`, `.deb`, `.rpm` (FFmpeg inclus).
