# Obsidoc

Plugin Obsidian qui transforme une note, une sélection ou un dossier entier en PDF ou en document Word (.docx) professionnel : couverture, table des matières cliquable et paginée, signets, images incorporées, sauts de page soignés.

Fonctionne sur ordinateur (Windows, macOS, Linux), Obsidian 1.5 ou plus récent. Tout se passe en local : aucune donnée n'est envoyée, et les polices sont fournies avec le plugin.

## Installation

1. Créer le dossier `.obsidian/plugins/obsidoc/` dans le coffre.
2. Y copier `main.js`, `manifest.json` et `styles.css`.
3. Dans Obsidian : **Réglages > Modules complémentaires**, actualiser la liste et activer **Obsidoc**.

## Utilisation

| Pour exporter | Faire |
| --- | --- |
| Un dossier | Clic droit sur le dossier > **Exporter le dossier en PDF ou Word** |
| Une note | Clic droit > **Exporter en PDF ou Word**, icône du ruban, ou commande **Exporter la note en PDF ou Word** |
| Plusieurs notes | Les sélectionner dans l'explorateur, puis clic droit |
| Une note, sans fenêtre | Commande **Exporter la note avec les réglages par défaut** |

La fenêtre d'export permet de choisir le fichier produit (PDF, Word ou les deux), de régler le document, de décocher des notes et d'afficher l'aperçu du PDF avant de l'enregistrer. Elle signale aussi ce qui mérite un coup d'œil : image introuvable, note vide ignorée, table des matières périmée.

Un nouvel export remplace le précédent. Un fichier venu d'ailleurs, ou un document Word que vous avez modifié, n'est jamais écrasé : l'export prend alors un nom voisin.

## Document Word

Le `.docx` est un vrai document modifiable : styles de titres (donc volet de navigation), listes, tableaux, notes de bas de page et équations natives. Il reprend le sommaire cliquable, les images, les en-têtes et les mêmes règles de coupure que le PDF.

- **Numéros de page** : ils sont calculés à l'export en reproduisant la mise en page de Word. Après une modification du texte, `Ctrl+A` puis `F9` les met à jour. Si le calcul est impossible, Word propose de les remplir à l'ouverture.
- **Polices** : Calibri, Cambria et Consolas, présentes avec Word, remplacent celles du PDF.
- **Diagrammes** Mermaid : ils deviennent des images.

## Table des matières et ToC-Maker

Si le dossier contient une note générée par [ToC-Maker](https://github.com/joblinours/ToC-Maker), Obsidoc la reprend : ordre des notes, profondeur et libellés sont conservés. Dans le document, chaque ligne devient un lien cliquable et porte son numéro de page, donc la table sert aussi une fois imprimée. Sans note ToC-Maker, la table est générée automatiquement.

- **Titres répétés** : si « Prévention » apparaît dix fois dans une note, chaque ligne mène à sa propre section.
- **Faux titres** : ToC-Maker prend les `# commentaires` des blocs de code pour des titres. Ces lignes sont retirées (les versions récentes de ToC-Maker ne les produisent plus).
- **Notes ajoutées depuis** : elles sont placées à la fin du document et signalées.
- **Table seule** : exporter la note de table des matières exporte aussi les notes qu'elle liste (désactivable).
- **Sous-dossiers** : leurs propres tables ToC-Maker sont converties sur place.

## Sauts de page

- Chaque note commence sur une nouvelle page (désactivable).
- Un titre, ou une phrase finissant par « : », reste avec ce qui le suit.
- Images, diagrammes, lignes de tableau et blocs courts ne sont jamais coupés. Les longs blocs de code et tableaux le sont proprement, avec l'en-tête du tableau répété.
- Le code et les tableaux trop larges sont réduits, puis repliés si cela ne suffit pas.

Pour forcer un saut de page, écrire sur une ligne à part :

```
%% saut de page %%
```

`%% pagebreak %%`, `<!-- pagebreak -->` et `\newpage` fonctionnent aussi.

## Propriétés reconnues dans une note

| Propriété | Effet |
| --- | --- |
| `title` | Titre du document (note exportée seule) |
| `subtitle` ou `sous-titre` | Sous-titre |
| `author` ou `auteur` | Auteur |
| `pdf: false` | Exclut la note des exports de dossier |

## Personnalisation

Trois styles (Moderne, Classique, Compact), couleur d'accent, logo, mention du type « Confidentiel » ou « TLP:AMBER », formats A4, A5, Letter et Legal. Pour aller plus loin, indiquer dans les réglages le chemin d'un fichier `.css` du coffre : il s'applique après le style choisi, au PDF uniquement. Les classes disponibles sont dans [`src/styles/print.css`](src/styles/print.css).

## Limites

- Les vidéos, sons, pages web et PDF intégrés dans une note sont remplacés par un repère indiquant leur nom.
- Une image distante doit être accessible au moment de l'export.
- Le thème d'Obsidian n'est pas repris : le document a sa propre mise en page, pensée pour le papier.

## Développement

```bash
npm install
```

```bash
npm run dev
```

`npm run build` vérifie les types et produit `main.js`, `npm test` lance les tests.

| Dossier | Rôle |
| --- | --- |
| `src/core/sources.ts`, `toc-maker.ts` | Choix et ordre des notes, lecture des tables ToC-Maker |
| `src/core/render.ts` | Rendu par Obsidian, nettoyage, images et liens |
| `src/core/document.ts`, `src/styles/print.css` | Assemblage et mise en page |
| `src/core/print-window.ts` | Fenêtre Chromium invisible : ajustements et impression |
| `src/core/pdf.ts` | Signets, en-têtes et métadonnées |
| `src/core/docx.ts`, `docx-media.ts`, `word-layout.ts` | Document Word |

Le PDF est imprimé au moins deux fois : la première passe donne la page de chaque titre, la suivante inscrit ces numéros dans la table.

## Licence

MIT. Les polices Inter, JetBrains Mono et Source Serif 4 sont sous [SIL Open Font License](assets/fonts/LICENSE.txt).
