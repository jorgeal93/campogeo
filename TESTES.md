# Testes da V0.3

## Carga real

Arquivo testado: `20260720_1433_IFC 2026 KLABIN_PR-SP GERAL_flxCarga.opt`

Resultado do parser:

- 90 configurações
- 62 propriedades
- 501 talhões
- 706 parcelas
- 17 integrantes
- 706 coordenadas válidas

## Fluxo funcional automatizado

Cenário executado em viewport de celular:

1. Importação da carga `.opt`.
2. Abertura da primeira parcela.
3. Registro de 5 árvores em CAP.
4. Encerramento do CAP.
5. Registro sequencial de 5 alturas amostrais.
6. Seleção automática das 4 maiores árvores.
7. Confirmação sequencial das 4 dominantes.
8. Revisão sem pendências.
9. Conclusão da parcela.

Resultado final:

- Status: concluída
- Progresso: 100%
- Erros JavaScript no fluxo: nenhum

O teste também confirmou que alturas já existentes não validam dominantes automaticamente: cada dominante precisa passar pela etapa de confirmação sequencial.

## Teste de regressão V0.3.1

- Parser executado com a carga real: 90 configurações, 62 propriedades, 501 talhões, 706 parcelas, 17 integrantes e 706 coordenadas válidas.
- JavaScript validado com `node --check`.
- O input de arquivo está sem filtro `accept`, permitindo que Android/iOS exibam arquivos `.opt` de MIME desconhecido.
