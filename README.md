# CampoForest V0.3

Aplicativo PWA offline para inventário florestal, baseado na carga `.opt` real enviada para o projeto.

## Implementado

- Importação direta de carga `.opt` do FlorExel/Forest Mobile.
- Leitura de propriedades, talhões, parcelas, coordenadas, espécies e regras da carga.
- Conversão de coordenadas UTM para latitude/longitude.
- Mapa das parcelas com busca, status, GPS e abertura direta da coleta.
- Download prévio de tiles quando utilizado um provedor que autorize armazenamento offline.
- Coleta sequencial de CAP com controle de linha e árvore.
- Alturas amostrais chamadas uma por vez, em ordem de linha e árvore.
- Dominantes selecionadas entre os maiores CAP e chamadas uma por vez, em ordem de campo.
- Progresso permanente da parcela: CAP, alturas e dominantes.
- Validação antes da conclusão.
- Salvamento automático em IndexedDB e retomada da última parcela.
- Backup e restauração em JSON.
- PWA instalável.

## Teste local

Execute um servidor HTTP dentro da pasta. Exemplo:

```bash
python -m http.server 8080
```

Abra `http://localhost:8080`, importe a carga `.opt` e teste o fluxo:

`Mapa → Parcela → CAP → Alturas → Dominantes → Revisão`.

## Publicação no GitHub Pages

Envie todo o conteúdo desta pasta para a raiz do repositório. O arquivo `.nojekyll` já está incluído.

## Limitação atual

O backup da coleta é exportado em JSON. A geração de uma carga de retorno `.opt` compatível com o FlorExel ainda depende da comparação com um arquivo já coletado e exportado pelo Forest Mobile.

## V0.3.1 — correção para celular

- O seletor não restringe mais arquivos por MIME/extensão, pois alguns celulares ocultavam `.opt`.
- O botão principal usa o seletor nativo por `label`, mais confiável em Android e iPhone.
- Leitura com `File.arrayBuffer()` e alternativa por `FileReader`.
- Decodificação Latin-1 própria, sem depender de `TextDecoder` no navegador.
- Mostra as etapas **abrindo**, **decodificando** e **salvando**.
- A carga continua sendo importada mesmo se o componente do mapa não carregar; nesse caso, abre a lista de parcelas.
- O estado é gravado no IndexedDB antes de abrir o mapa.
- Service Worker atualizado para evitar que a versão antiga permaneça presa no cache.
