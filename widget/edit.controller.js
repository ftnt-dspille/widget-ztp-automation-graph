/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// EDIT controller — the config editor. Loads only when the host opens
// "Edit Config". The SOAR shell opens it as a $uibModal, so wire the modal
// close/dismiss contract: save() must close with the config; cancel() dismisses.
(function () {
  angular
    .module("cybersponse")
    .controller("editZtpAutomationGraph104DevCtrl", editZtpAutomationGraph104DevCtrl);

  editZtpAutomationGraph104DevCtrl.$inject = ["$scope", "$uibModalInstance"];

  function editZtpAutomationGraph104DevCtrl($scope, $uibModalInstance) {
    // `$scope.config` is bound to the widget config the view will receive.
    $scope.config = $scope.config || {};
    if ($scope.config.title === undefined) $scope.config.title = "ZTP Automation Step Graph";
    if ($scope.config.pollSeconds === undefined) $scope.config.pollSeconds = 6;
    if ($scope.config.openInNewTab === undefined) $scope.config.openInNewTab = true;

    // Modal contract — without these, Save/Cancel won't close the SOAR modal.
    $scope.save = function () {
      if ($uibModalInstance) $uibModalInstance.close($scope.config);
    };
    $scope.cancel = function () {
      if ($uibModalInstance) $uibModalInstance.dismiss("cancel");
    };
  }
})();
